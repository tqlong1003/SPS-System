//======= Bàn giao khách hàng & trạng thái làm việc của nhân viên (kho chờ phân công, người phụ...).=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { TRANG_THAI_NHAC_LICH, VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { ghiNhatKyHoatDong } = require('./activity')
const { TRANG_THAI_KHIEU_NAI } = require('./complaints')
const { chuanHoaObjectId, dinhDangNgay, dinhDangNgayGio } = require('../tien_ich/helpers')



// Nhân viên chăm sóc phụ được đặt ở cấp NHÂN VIÊN:
//   - users.backupStaffId     : mỗi nhân viên có đúng 1 người phụ, thay thế cho TẤT CẢ khách mình chuyên quản
//                               (1 người có thể là phụ của nhiều nhân viên; 2 người là phụ của nhau được phép, admin sẽ thấy cảnh báo)
//   - customers.assignedTo    : nhân viên chuyên quản hiện tại
//   - customers.returnToStaffId: chủ cũ đang nghỉ phép; khi họ đi làm lại, tạo yêu cầu "Đi làm lại" để trả khách về
//
// Quy trình bàn giao (admin xét duyệt, KHÔNG tự bàn giao):
//   1. Nhân viên (hoặc admin) gửi yêu cầu bàn giao (chọn khách, lý do Nghỉ phép / Nghỉ việc / Đi làm lại).
//   2. Admin xem và Duyệt hoặc Từ chối.
//   3. Khi duyệt: Nghỉ phép / Nghỉ việc -> khách chuyển cho nhân viên phụ của người bàn giao; đơn hàng, bảo hành,
//      khiếu nại chưa đóng và lịch nhắc chưa xong đi theo người mới. Mọi lần bàn giao được ghi vào "handover_logs".
//   - Nghỉ phép: ghi nhớ chủ cũ trong returnToStaffId.
//   - Đi làm lại: khách trả về đúng chủ cũ (returnToStaffId).
//   - Nghỉ việc: người cũ rời khỏi hồ sơ khách.

// [Công dụng] Quy trình BÀN GIAO khách khi nhân viên nghỉ phép/nghỉ việc/đi làm lại: gửi yêu cầu -> admin duyệt/từ chối -> khách chuyển cho nhân viên phụ; mọi lần bàn giao ghi vào handover_logs.
const TRANG_THAI_BAN_GIAO = { CHO_DUYET: 'Chờ duyệt', DA_DUYET: 'Đã duyệt', TU_CHOI: 'Từ chối', DA_HUY: 'Đã hủy' }

const DANH_SACH_TRANG_THAI_BAN_GIAO = Object.values(TRANG_THAI_BAN_GIAO)

const LY_DO_BAN_GIAO = ['Nghỉ phép', 'Nghỉ việc', 'Đi làm lại']

const LY_DO_DI_LAM_LAI = 'Đi làm lại'


// ---- Trạng thái làm việc của nhân viên (users.availability) ----
// 'available' = đang làm việc (mặc định khi chưa có trường này), 'on_leave' = tạm vắng.
// Chỉ nhân viên đang làm việc mới được nhận khách bàn giao; nếu cả chuyên quản và người phụ đều vắng
// thì khách về "kho chờ admin phân công" (customers.pendingReassign = true, assignedTo = null).
// [Công dụng] Trạng thái làm việc của nhân viên (đang làm / tạm vắng) và tên 'kho chờ admin phân công' cho khách không có ai nhận.
const NHAN_VIEN_DANG_LAM = 'available'

const NHAN_VIEN_TAM_VANG = 'on_leave'

const TEN_KHO_CHO_PHAN_CONG = 'Chờ admin phân công'

const TRUONG_KHO_CHO_BO_TRONG = { pendingReassign: '', pendingReassignAt: '', pendingReassignReason: '' }


// [Công dụng] Kiểm tra nhân viên có đang làm việc không (mặc định là có).
function nhanVienDangLamViec(account) {
  return !!account && account.availability !== NHAN_VIEN_TAM_VANG
}


// [Công dụng] Đặt trạng thái làm việc (tạm vắng kèm ngày nghỉ / đi làm lại).
async function datTrangThaiLamViecNhanVien(db, staffId, status, extra = {}) {
  const id = chuanHoaObjectId(staffId)
  if (!id) return
  if (status === NHAN_VIEN_TAM_VANG) {
    await db.collection('users').updateOne({ _id: id }, {
      $set: { availability: NHAN_VIEN_TAM_VANG, leaveFrom: extra.leaveFrom || '', leaveTo: extra.leaveTo || '', availabilityAt: new Date() }
    })
  } else {
    await db.collection('users').updateOne({ _id: id }, {
      $set: { availability: NHAN_VIEN_DANG_LAM, availabilityAt: new Date() },
      $unset: { leaveFrom: '', leaveTo: '' }
    })
  }
}


// [Công dụng] Lấy trạng thái làm việc của người đang đăng nhập (hiện nút 'Tôi đã đi làm lại').
async function layTrangThaiLamViecCuaToi(userId) {
  try {
    const u = await fastify.mongo.db.collection('users').findOne({ _id: chuanHoaObjectId(userId) }, { projection: { availability: 1 } })
    return u && u.availability ? u.availability : NHAN_VIEN_DANG_LAM
  } catch (err) {
    fastify.log.error(err)
    return NHAN_VIEN_DANG_LAM
  }
}


// Nhân viên (role 'user') CHƯA có nhân viên chăm sóc phụ: chưa chỉ định, người phụ đã bị xóa, hoặc tự đặt mình làm phụ.
// Không lưu riêng: tính trực tiếp từ users.backupStaffId nên luôn đúng ngay khi cấp / sửa / xóa tài khoản.
// [Công dụng] Tìm nhân viên chưa có người chăm sóc phụ (chưa chỉ định, người phụ đã xóa, hoặc tự đặt mình) để cảnh báo admin.
async function layNhanVienChuaCoNguoiPhu() {
  try {
    const staffAll = await fastify.mongo.db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }, { projection: { name: 1, username: 1, role: 1, backupStaffId: 1 } }).toArray()
    const ids = new Set(staffAll.map(a => String(a._id)))
    return staffAll
      .filter(a => a.role === 'user' && (!a.backupStaffId || !ids.has(String(a.backupStaffId)) || String(a.backupStaffId) === String(a._id)))
      .map(a => ({ _id: String(a._id), name: a.name || a.username }))
      .sort((x, y) => x.name.localeCompare(y.name, 'vi'))
  } catch (err) {
    fastify.log.error(err)
    return []
  }
}


// Số khách hàng CHƯA có nhân viên chuyên quản (assignedTo rỗng) - gồm cả khách đang ở kho chờ phân công
// [Công dụng] Đếm khách chưa có nhân viên chuyên quản.
async function demKhachChuaPhanCong() {
  try {
    return await fastify.mongo.db.collection('customers').countDocuments({ assignedTo: null })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Số khách đang cần admin xử lý: (1) nằm trong kho chờ phân công, (2) chủ cũ đã đi làm lại nhưng khách chưa được trả
// [Công dụng] Đếm khách cần admin xử lý: nằm trong kho chờ phân công hoặc chủ cũ đã đi làm lại nhưng chưa được trả khách.
async function demKhachChoPhanCongLai() {
  try {
    const db = fastify.mongo.db
    const staffAll = await db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }, { projection: { _id: 1, availability: 1, backupStaffId: 1 } }).toArray()
    const byId = new Map(staffAll.map(a => [String(a._id), a]))
    const away = staffAll.filter(a => !nhanVienDangLamViec(a))
    // Chủ gốc đang vắng nhưng người phụ đã đi làm lại: khách chưa nằm ở người phụ cũng cần admin xem
    const backupReady = away
      .filter(a => a.backupStaffId && nhanVienDangLamViec(byId.get(String(a.backupStaffId))))
      .map(a => ({ returnToStaffId: a._id, assignedTo: { $ne: a.backupStaffId } }))
    return await db.collection('customers').countDocuments({
      $or: [
        { pendingReassign: true, assignedTo: null },
        { returnToStaffId: { $exists: true, $nin: [null, ...away.map(a => a._id)] } },
        ...backupReady
      ]
    })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Đưa 1 khách về kho chờ admin phân công (chỉ khi khách vẫn đang thuộc fromId). Trả về true nếu chuyển được.
// [Công dụng] Đưa khách về kho chờ admin phân công khi không có người nhận thay thế.
async function chuyenKhachVaoKhoCho(db, c, { fromId, fromName, reasonType, returnToStaffId, request, approver, source, note }) {
  const set = { assignedTo: null, pendingReassign: true, pendingReassignAt: new Date(), pendingReassignReason: reasonType, handoverAt: new Date() }
  const update = { $set: set }
  if (returnToStaffId) set.returnToStaffId = returnToStaffId
  else update.$unset = { returnToStaffId: '' }
  const res = await db.collection('customers').updateOne({ _id: c._id, assignedTo: fromId }, update)
  if (res.modifiedCount !== 1) return false
  await chuyenBanGhiKhachHang(db, [c._id], fromId, null)
  await ghiNhanBanGiao(db, {
    request: request || null, customer: c, fromId, fromName, toId: null, toName: TEN_KHO_CHO_PHAN_CONG,
    reasonType, approver, source, note
  })
  return true
}


// Map _id -> tên hiển thị của các tài khoản
// [Công dụng] Tạo bảng tra tên hiển thị theo _id tài khoản.
async function layBanDoTenNhanVien(db, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))].filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))
  if (!unique.length) return new Map()
  const list = await db.collection('users').find({ _id: { $in: unique } }).toArray()
  return new Map(list.map(u => [u._id.toString(), u.name || u.username]))
}


// Map _id -> tài khoản NỘI BỘ còn tồn tại (admin / nhân viên)
// [Công dụng] Tạo bảng tra các tài khoản nội bộ còn tồn tại theo _id.
async function layBanDoNhanVienHopLe(db, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))].filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))
  if (!unique.length) return new Map()
  const list = await db.collection('users').find({ _id: { $in: unique }, role: { $in: VAI_TRO_NOI_BO } }).toArray()
  return new Map(list.map(u => [u._id.toString(), u]))
}


// [Công dụng] Đếm yêu cầu bàn giao đang chờ duyệt (huy hiệu cho admin).
async function demBanGiaoChoDuyet() {
  try {
    return await fastify.mongo.db.collection('handover_requests').countDocuments({ status: TRANG_THAI_BAN_GIAO.CHO_DUYET })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Chuyển dữ liệu đang xử lý của các khách hàng sang người mới (chỉ những bản ghi đang gán cho người cũ):
// đơn hàng, phiếu bảo hành, lịch nhắc chưa xong, khiếu nại chưa đóng. Dữ liệu đã hoàn tất vẫn giữ nguyên.
// [Công dụng] Chuyển đơn, bảo hành, lịch nhắc chưa xong, khiếu nại chưa đóng của khách sang người phụ trách mới; dữ liệu đã hoàn tất giữ nguyên.
async function chuyenBanGhiKhachHang(db, customerIds, fromId, toId) {
  if (!customerIds.length) return
  const byCustomer = { customerId: { $in: customerIds }, assignedTo: fromId }
  const change = { $set: { assignedTo: toId } }
  await Promise.all([
    db.collection('orders').updateMany(byCustomer, change),
    db.collection('warranties').updateMany(byCustomer, change),
    db.collection('reminders').updateMany({ ...byCustomer, status: TRANG_THAI_NHAC_LICH[0] }, change),
    db.collection('complaints').updateMany({ ...byCustomer, status: { $ne: TRANG_THAI_KHIEU_NAI.DA_DONG } }, change)
  ])
}


// Ghi 1 dòng lịch sử bàn giao + 1 dòng vào lịch sử chăm sóc của khách hàng
// [Công dụng] Ghi 1 dòng lịch sử bàn giao và 1 dòng vào lịch sử chăm sóc của khách.
async function ghiNhanBanGiao(db, { request, customer, fromId, fromName, toId, toName, reasonType, approver, source, note }) {
  await db.collection('handover_logs').insertOne({
    requestId: request ? request._id : null,
    requestCode: request ? request.requestCode : '',
    customerId: customer._id,
    customerCode: customer.customerCode || '',
    customerName: customer.name || '',
    fromStaffId: fromId,
    fromStaffName: fromName,
    toStaffId: toId,
    toStaffName: toName,
    reasonType,
    leaveFrom: request ? (request.leaveFrom || '') : '',
    leaveTo: request ? (request.leaveTo || '') : '',
    source, // 'request' = qua yêu cầu được admin duyệt, 'account_removed' = admin xóa tài khoản nhân viên
    note: note || '',
    approvedBy: approver ? chuanHoaObjectId(approver.id) : null,
    approvedByName: approver ? (approver.name || approver.username || 'Admin') : 'Hệ thống',
    createdAt: new Date()
  })
  await ghiNhatKyHoatDong(db, {
    customerId: customer._id,
    type: 'Bàn giao khách hàng',
    note: `${fromName} bàn giao cho ${toName} (${reasonType})${note ? `. Ghi chú: ${note}` : ''}`,
    userId: approver ? approver.id : null
  })
}


// Admin xóa tài khoản nhân viên = nghỉ hẳn: khách do người đó chuyên quản được chuyển cho nhân viên phụ của họ
// (nếu có), không có thì về "chưa phân công". Người bị xóa cũng được gỡ khỏi vị trí phụ của người khác.
// [Công dụng] Khi admin xóa tài khoản nhân viên: khách chuyển cho người phụ (hoặc về kho chờ), gỡ các tham chiếu và hủy yêu cầu đang chờ.
async function banGiaoKhiXoaTaiKhoan(db, removed, admin) {
  const customersCol = db.collection('customers')
  const owned = await customersCol.find({ assignedTo: removed._id }).toArray()
  let backup = removed.backupStaffId ? (await layBanDoNhanVienHopLe(db, [removed.backupStaffId])).get(String(removed.backupStaffId)) : null
  if (backup && !nhanVienDangLamViec(backup)) backup = null // người phụ đang vắng -> không giao cho họ
  const removedName = removed.name || removed.username || 'Nhân viên đã xóa'

  for (const c of owned) {
    if (backup && String(backup._id) !== String(removed._id)) {
      await customersCol.updateOne({ _id: c._id }, { $set: { assignedTo: backup._id }, $unset: { returnToStaffId: '' } })
      await chuyenBanGhiKhachHang(db, [c._id], removed._id, backup._id)
      await ghiNhanBanGiao(db, {
        request: null, customer: c, fromId: removed._id, fromName: removedName,
        toId: backup._id, toName: backup.name || backup.username, reasonType: 'Nghỉ việc',
        approver: admin, source: 'account_removed', note: 'Tài khoản nhân viên bị xóa khỏi hệ thống'
      })
    } else {
      // Không có người phụ đang làm việc -> về kho chờ admin phân công (giữ chủ gốc nếu đang giữ hộ người khác)
      const keep = c.returnToStaffId && String(c.returnToStaffId) !== String(removed._id) ? c.returnToStaffId : null
      await chuyenKhachVaoKhoCho(db, c, {
        fromId: removed._id, fromName: removedName, reasonType: 'Nghỉ việc', returnToStaffId: keep,
        request: null, approver: admin, source: 'account_removed_to_pool',
        note: 'Tài khoản bị xóa; không có nhân viên chăm sóc phụ đang làm việc'
      })
    }
  }
  // Gỡ người bị xóa khỏi vị trí phụ của nhân viên khác, và khỏi mọi tham chiếu "trả lại"
  await db.collection('users').updateMany({ backupStaffId: removed._id }, { $set: { backupStaffId: null } })
  await customersCol.updateMany({ returnToStaffId: removed._id }, { $unset: { returnToStaffId: '' } })
  // Yêu cầu bàn giao đang chờ của người này không còn ý nghĩa
  await db.collection('handover_requests').updateMany(
    { fromStaffId: removed._id, status: TRANG_THAI_BAN_GIAO.CHO_DUYET },
    { $set: { status: TRANG_THAI_BAN_GIAO.DA_HUY, reviewNote: 'Tài khoản nhân viên đã bị xóa', reviewedAt: new Date() } }
  )
}


// [Công dụng] Kiểm tra quyền xem yêu cầu bàn giao (admin, người bàn giao, người tạo).
function coQuyenXemBanGiao(req, request) {
  if (req.user.role === 'admin') return true
  const me = String(req.user.id)
  return String(request.fromStaffId || '') === me || String(request.createdBy || '') === me
}


// Nhân viên phụ hợp lệ (còn tồn tại, khác chính mình) của 1 nhân viên; null nếu chưa có
// [Công dụng] Lấy nhân viên phụ hợp lệ của 1 nhân viên, chưa có thì trả null.
async function layTaiKhoanNguoiPhu(db, staffAccountOrId) {
  const account = staffAccountOrId && staffAccountOrId._id ? staffAccountOrId : await db.collection('users').findOne({ _id: chuanHoaObjectId(staffAccountOrId) })
  if (!account || !account.backupStaffId || String(account.backupStaffId) === String(account._id)) return null
  return (await layBanDoNhanVienHopLe(db, [account.backupStaffId])).get(String(account.backupStaffId)) || null
}


// Danh sách khách mà nhân viên đang chuyên quản; đánh dấu khách đã nằm trong 1 yêu cầu đang chờ duyệt.
// returnMode = true: chỉ các khách đang giữ hộ (có returnToStaffId) để trả về chủ cũ.
// [Công dụng] Lấy danh sách khách có thể bàn giao, đánh dấu khách đã nằm trong yêu cầu đang chờ; returnMode chỉ lấy khách đang giữ hộ để trả chủ cũ.
async function taiDanhSachNguoiNhanBanGiao(db, fromId, returnMode = false) {
  const pending = await db.collection('handover_requests')
    .find({ status: TRANG_THAI_BAN_GIAO.CHO_DUYET, fromStaffId: fromId }, { projection: { customerIds: 1 } }).toArray()
  const locked = new Set(pending.flatMap(r => (r.customerIds || []).map(String)))
  const filter = { assignedTo: fromId }
  if (returnMode) filter.returnToStaffId = { $ne: null, $exists: true }
  const customers = await db.collection('customers').find(filter).sort({ name: 1 }).toArray()
  const returnNames = returnMode ? await layBanDoTenNhanVien(db, customers.map(c => c.returnToStaffId)) : new Map()
  return customers.map(c => ({
    _id: c._id,
    customerCode: c.customerCode,
    name: c.name,
    phone: c.phone || '',
    returnToName: c.returnToStaffId ? (returnNames.get(String(c.returnToStaffId)) || '') : '',
    locked: locked.has(String(c._id))
  }))
}


// [Công dụng] Dữ liệu cho form tạo yêu cầu bàn giao.
async function taoDuLieuFormBanGiao(req, { fromIdRaw, form, error } = {}) {
  const db = fastify.mongo.db
  const isAdminUser = req.user.role === 'admin'
  const fromId = isAdminUser ? chuanHoaObjectId(fromIdRaw) : chuanHoaObjectId(req.user.id)
  const staffList = isAdminUser
    ? await db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).sort({ name: 1 }).toArray()
    : []
  const candidates = fromId ? await taiDanhSachNguoiNhanBanGiao(db, fromId, false) : []
  const returnCandidates = fromId ? await taiDanhSachNguoiNhanBanGiao(db, fromId, true) : []
  const fromAccount = fromId ? await db.collection('users').findOne({ _id: fromId, role: { $in: VAI_TRO_NOI_BO } }) : null
  const backup = fromAccount ? await layTaiKhoanNguoiPhu(db, fromAccount) : null
  return {
    user: req.user,
    staffList,
    fromStaffId: fromId ? String(fromId) : '',
    candidates,
    returnCandidates,
    backupName: backup ? (backup.name || backup.username) : '',
    hasBackup: !!backup && nhanVienDangLamViec(backup),
    backupAway: !!backup && !nhanVienDangLamViec(backup),
    reasons: LY_DO_BAN_GIAO,
    form: form || {},
    error: error || null
  }
}


// ---------- Chi tiết + duyệt ----------
// Người nhận của từng khách trong 1 yêu cầu (null nếu không xác định được)
// [Công dụng] Xác định người nhận của từng khách (nghỉ phép/nghỉ việc -> người phụ đang làm việc; đi làm lại -> chủ cũ).
async function xacDinhNguoiNhanBanGiao(db, request, customers) {
  const isReturn = request.reasonType === LY_DO_DI_LAM_LAI
  if (isReturn) {
    const valid = await layBanDoNhanVienHopLe(db, customers.map(c => c.returnToStaffId))
    return c => {
      const t = c.returnToStaffId ? valid.get(String(c.returnToStaffId)) : null
      return t && String(t._id) !== String(request.fromStaffId) ? t : null
    }
  }
  // Người phụ phải đang làm việc; nếu vắng / chưa chỉ định thì trả null -> khách về kho chờ admin phân công
  const backup = await layTaiKhoanNguoiPhu(db, request.fromStaffId)
  const usable = nhanVienDangLamViec(backup) ? backup : null
  return () => usable
}


// [Công dụng] Dữ liệu trang chi tiết yêu cầu: từng khách sẽ chuyển cho ai, cảnh báo thiếu người nhận, quyền duyệt/hủy.
async function taoDuLieuChiTietBanGiao(req, request, extra = {}) {
  const db = fastify.mongo.db
  const ids = request.customerIds || []
  const customers = await db.collection('customers').find({ _id: { $in: ids } }).toArray()
  const customerById = new Map(customers.map(c => [String(c._id), c]))
  const targetFor = await xacDinhNguoiNhanBanGiao(db, request, customers)
  const names = await layBanDoTenNhanVien(db, [request.fromStaffId, request.createdBy, request.reviewedBy, ...customers.map(c => c.assignedTo)])
  const isPending = request.status === TRANG_THAI_BAN_GIAO.CHO_DUYET

  const rows = ids.map(id => {
    const c = customerById.get(String(id))
    if (!c) return { id, missing: true }
    const stale = String(c.assignedTo || '') !== String(request.fromStaffId)
    const target = targetFor(c)
    return {
      id, _id: c._id, customerCode: c.customerCode, name: c.name,
      stale,
      currentOwnerName: c.assignedTo ? (names.get(String(c.assignedTo)) || 'Chưa rõ') : 'Chưa phân công',
      targetName: target ? (target.name || target.username) : (request.reasonType === LY_DO_DI_LAM_LAI ? '' : TEN_KHO_CHO_PHAN_CONG),
      hasTarget: !!target || request.reasonType !== LY_DO_DI_LAM_LAI,
      toPool: !target && request.reasonType !== LY_DO_DI_LAM_LAI
    }
  })
  const missingTarget = isPending && rows.some(r => !r.missing && !r.stale && !r.hasTarget)

  const logs = request.status === TRANG_THAI_BAN_GIAO.DA_DUYET
    ? await db.collection('handover_logs').find({ requestId: request._id }).sort({ createdAt: 1 }).toArray()
    : []

  return {
    user: req.user,
    request: {
      ...request,
      fromName: names.get(String(request.fromStaffId)) || request.fromStaffName || 'Không rõ',
      createdByName: names.get(String(request.createdBy)) || 'Không rõ',
      reviewedByName: request.reviewedByName || names.get(String(request.reviewedBy)) || '',
      createdAtText: dinhDangNgayGio(request.createdAt),
      reviewedAtText: request.reviewedAt ? dinhDangNgayGio(request.reviewedAt) : '',
      leaveFromText: request.leaveFrom ? dinhDangNgay(request.leaveFrom) : '',
      leaveToText: request.leaveTo ? dinhDangNgay(request.leaveTo) : ''
    },
    rows, logs: logs.map(l => ({ ...l, createdAtText: dinhDangNgayGio(l.createdAt) })),
    isPending, missingTarget,
    poolCount: rows.filter(r => r.toPool && !r.stale).length,
    isReturn: request.reasonType === LY_DO_DI_LAM_LAI,
    canReview: req.user.role === 'admin' && isPending,
    canCancel: isPending && coQuyenXemBanGiao(req, request),
    error: null, success: null,
    ...extra
  }
}


// [Công dụng] Tìm yêu cầu bàn giao và kiểm tra quyền xem, trả 404/403 nếu không hợp lệ.
async function timBanGiaoTheoYeuCau(req, reply) {
  const id = chuanHoaObjectId(req.params.id)
  const request = id ? await fastify.mongo.db.collection('handover_requests').findOne({ _id: id }) : null
  if (!request) { reply.status(404).send('❌ Không tìm thấy yêu cầu bàn giao'); return null }
  if (!coQuyenXemBanGiao(req, request)) { reply.status(403).send('❌ Bạn không có quyền xem yêu cầu này'); return null }
  return request
}


// Gom các khách cần admin xử lý thành 3 nhóm:
//  1. returnGroups: chủ cũ (chuyên quản) ĐÃ ĐI LÀM LẠI (nhân viên tự bấm hoặc admin đổi trạng thái) nhưng khách chưa được trả -> admin xác nhận trả về chủ cũ
//  2. backupGroups: chủ cũ vẫn vắng nhưng NGƯỜI PHỤ đã đi làm lại -> khách (trong kho hoặc đang ở người giữ hộ khác) được gợi ý giao người phụ giữ hộ
//  3. poolList: khách trong kho mà cả chuyên quản lẫn người phụ đều vắng / không có -> admin tự chọn người nhận
// [Công dụng] Gom khách cần admin xử lý thành 3 nhóm: trả về chủ cũ đã đi làm lại, giao cho người phụ giữ hộ, khách trong kho chờ phân công.
async function taoTongQuanKhoCho(db) {
  const staffAll = await db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).toArray()
  const staffById = new Map(staffAll.map(s => [String(s._id), s]))
  const awayIds = staffAll.filter(s => !nhanVienDangLamViec(s)).map(s => s._id)
  const tenCua = s => (s ? (s.name || s.username) : '')

  // Chủ gốc đang vắng nhưng người phụ đã đi làm lại: khách đang ở người giữ hộ khác (hoặc trong kho) cũng được gợi ý giao người phụ
  const backupReady = staffAll
    .filter(a => !nhanVienDangLamViec(a) && a.backupStaffId && nhanVienDangLamViec(staffById.get(String(a.backupStaffId))))
    .map(a => ({ returnToStaffId: a._id, assignedTo: { $ne: a.backupStaffId } }))

  const customers = await db.collection('customers').find({
    $or: [
      { pendingReassign: true, assignedTo: null },
      { returnToStaffId: { $exists: true, $nin: [null, ...awayIds] } },
      ...backupReady
    ]
  }).sort({ name: 1 }).toArray()

  const returnGroups = new Map()
  const backupGroups = new Map()
  const poolList = []
  const backupCache = new Map()
  const nguoiPhuCua = async owner => {
    const key = String(owner._id)
    if (!backupCache.has(key)) backupCache.set(key, await layTaiKhoanNguoiPhu(db, owner))
    return backupCache.get(key)
  }
  const themVao = (map, owner, extra, row) => {
    const key = String(owner._id)
    if (!map.has(key)) map.set(key, { ownerId: key, ownerName: tenCua(owner), ...extra, customers: [] })
    map.get(key).customers.push(row)
  }

  for (const c of customers) {
    const owner = c.returnToStaffId ? staffById.get(String(c.returnToStaffId)) : null
    const inPool = c.pendingReassign === true && !c.assignedTo
    const holder = c.assignedTo ? staffById.get(String(c.assignedTo)) : null
    const row = {
      _id: c._id, customerCode: c.customerCode, name: c.name, phone: c.phone || '',
      holderName: c.assignedTo ? (tenCua(holder) || 'Chưa rõ') : TEN_KHO_CHO_PHAN_CONG,
      ownerName: tenCua(owner),
      reason: c.pendingReassignReason || '',
      sinceText: c.pendingReassignAt ? dinhDangNgayGio(c.pendingReassignAt) : ''
    }
    if (owner && nhanVienDangLamViec(owner)) {
      themVao(returnGroups, owner, {}, row)
    } else {
      const backup = owner ? await nguoiPhuCua(owner) : null
      if (backup && nhanVienDangLamViec(backup) && String(c.assignedTo || '') !== String(backup._id)) {
        themVao(backupGroups, owner, { backupName: tenCua(backup) }, row)
      } else if (inPool) {
        poolList.push(row)
      }
    }
  }

  return {
    returnGroups: [...returnGroups.values()],
    backupGroups: [...backupGroups.values()],
    poolList,
    availableStaff: staffAll.filter(nhanVienDangLamViec).sort((a, b) => tenCua(a).localeCompare(tenCua(b), 'vi'))
      .map(s => ({ _id: s._id, name: tenCua(s), role: s.role })),
    total: customers.length
  }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  DANH_SACH_TRANG_THAI_BAN_GIAO,
  LY_DO_BAN_GIAO,
  LY_DO_DI_LAM_LAI,
  NHAN_VIEN_DANG_LAM,
  NHAN_VIEN_TAM_VANG,
  TEN_KHO_CHO_PHAN_CONG,
  TRANG_THAI_BAN_GIAO,
  TRUONG_KHO_CHO_BO_TRONG,
  banGiaoKhiXoaTaiKhoan,
  chuyenBanGhiKhachHang,
  chuyenKhachVaoKhoCho,
  datTrangThaiLamViecNhanVien,
  demBanGiaoChoDuyet,
  demKhachChoPhanCongLai,
  demKhachChuaPhanCong,
  ghiNhanBanGiao,
  layBanDoNhanVienHopLe,
  layBanDoTenNhanVien,
  layNhanVienChuaCoNguoiPhu,
  layTaiKhoanNguoiPhu,
  layTrangThaiLamViecCuaToi,
  nhanVienDangLamViec,
  taiDanhSachNguoiNhanBanGiao,
  taoDuLieuChiTietBanGiao,
  taoDuLieuFormBanGiao,
  taoTongQuanKhoCho,
  timBanGiaoTheoYeuCau,
  xacDinhNguoiNhanBanGiao
}
