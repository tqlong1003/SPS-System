// =====Bàn giao khách hàng, kho chờ phân công, trạng thái làm việc.==========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { laAdmin, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { DANH_SACH_TRANG_THAI_BAN_GIAO, LY_DO_BAN_GIAO, LY_DO_DI_LAM_LAI, NHAN_VIEN_DANG_LAM, NHAN_VIEN_TAM_VANG, TEN_KHO_CHO_PHAN_CONG, TRANG_THAI_BAN_GIAO, TRUONG_KHO_CHO_BO_TRONG, chuyenBanGhiKhachHang, chuyenKhachVaoKhoCho, datTrangThaiLamViecNhanVien, ghiNhanBanGiao, layBanDoTenNhanVien, layTaiKhoanNguoiPhu, nhanVienDangLamViec, taiDanhSachNguoiNhanBanGiao, taoDuLieuChiTietBanGiao, taoDuLieuFormBanGiao, taoTongQuanKhoCho, timBanGiaoTheoYeuCau, xacDinhNguoiNhanBanGiao } = require('../nghiep_vu/handover')
const { chuanHoaObjectId, chuyenChuoiNgayCucBo, chuyenThanhMang, dinhDangNgay, dinhDangNgayGio, taoRegexChuaTuKhoa } = require('../tien_ich/helpers')


// ---------- Danh sách yêu cầu ----------
// [Công dụng] Danh sách yêu cầu bàn giao, lọc theo trạng thái kèm số đếm.
fastify.get('/handovers', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const me = chuanHoaObjectId(req.user.id)
  const base = req.user.role === 'admin' ? {} : { $or: [{ fromStaffId: me }, { createdBy: me }] }
  const statusFilter = DANH_SACH_TRANG_THAI_BAN_GIAO.includes(req.query.status) ? req.query.status : ''
  const filter = statusFilter ? { ...base, status: statusFilter } : base

  const [requests, countRows] = await Promise.all([
    db.collection('handover_requests').find(filter).sort({ createdAt: -1 }).limit(300).toArray(),
    db.collection('handover_requests').aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()
  ])
  const counts = Object.fromEntries(countRows.map(r => [r._id, r.n]))
  const names = await layBanDoTenNhanVien(db, requests.flatMap(r => [r.fromStaffId, r.createdBy]))

  return reply.view('handovers.pug', {
    user: req.user,
    requests: requests.map(r => ({
      ...r,
      fromName: names.get(String(r.fromStaffId)) || r.fromStaffName || 'Không rõ',
      createdByName: names.get(String(r.createdBy)) || 'Không rõ',
      createdAtText: dinhDangNgay(r.createdAt),
      customerCount: (r.customerIds || []).length
    })),
    statusFilter, counts, statuses: DANH_SACH_TRANG_THAI_BAN_GIAO
  })
})


// ---------- Tạo yêu cầu ----------
// [Công dụng] Hiển thị form tạo yêu cầu bàn giao.
fastify.get('/handovers/new', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  return reply.view('handover_form.pug', await taoDuLieuFormBanGiao(req, { fromIdRaw: req.query.from }))
})


// [Công dụng] Tạo yêu cầu bàn giao: kiểm tra lý do, ngày nghỉ, khách chọn phải thuộc đúng người bàn giao và chưa nằm trong yêu cầu khác.
fastify.post('/handovers/new', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const isAdminUser = req.user.role === 'admin'
  const fromId = isAdminUser ? chuanHoaObjectId(body.fromStaffId) : chuanHoaObjectId(req.user.id)
  const baoLoi = async message => reply.view('handover_form.pug', await taoDuLieuFormBanGiao(req, { fromIdRaw: fromId, form: body, error: message }))

  if (!fromId) return baoLoi('Vui lòng chọn nhân viên cần bàn giao khách hàng.')
  const fromAccount = await db.collection('users').findOne({ _id: fromId, role: { $in: VAI_TRO_NOI_BO } })
  if (!fromAccount) return baoLoi('Không tìm thấy tài khoản nhân viên.')

  const reasonType = String(body.reasonType || '')
  if (!LY_DO_BAN_GIAO.includes(reasonType)) return baoLoi('Vui lòng chọn lý do bàn giao.')
  const isReturn = reasonType === LY_DO_DI_LAM_LAI

  const leaveFrom = String(body.leaveFrom || '').trim()
  const leaveTo = String(body.leaveTo || '').trim()
  if (reasonType === 'Nghỉ phép') {
    if (!leaveFrom || !leaveTo) return baoLoi('Nghỉ phép: vui lòng nhập ngày bắt đầu và ngày dự kiến đi làm lại.')
    if (leaveTo < leaveFrom) return baoLoi('Ngày đi làm lại không được trước ngày bắt đầu nghỉ.')
  }

  const idList = [...new Set(chuyenThanhMang(body.customerIds).map(chuanHoaObjectId).filter(Boolean).map(String))].map(id => new ObjectId(id))
  if (!idList.length) return baoLoi('Vui lòng chọn ít nhất 1 khách hàng để bàn giao.')

  // Chỉ nhận khách đang do đúng người này chuyên quản và chưa nằm trong yêu cầu nào đang chờ
  const candidates = await taiDanhSachNguoiNhanBanGiao(db, fromId, isReturn)
  const allowed = new Map(candidates.filter(c => !c.locked).map(c => [String(c._id), c]))
  if (idList.some(id => !allowed.has(String(id)))) {
    return baoLoi('Danh sách khách hàng không hợp lệ (có khách không thuộc nhân viên này hoặc đã nằm trong yêu cầu khác đang chờ duyệt).')
  }

  const now = new Date()
  const inserted = await db.collection('handover_requests').insertOne({
    requestCode: `BG-${Date.now().toString().slice(-7)}`,
    fromStaffId: fromId,
    fromStaffName: fromAccount.name || fromAccount.username,
    customerIds: idList,
    reasonType,
    leaveFrom: reasonType === 'Nghỉ phép' ? leaveFrom : '',
    leaveTo: reasonType === 'Nghỉ phép' ? leaveTo : '',
    note: String(body.note || '').trim(),
    status: TRANG_THAI_BAN_GIAO.CHO_DUYET,
    createdBy: chuanHoaObjectId(req.user.id),
    createdAt: now
  })
  return reply.redirect(`/handovers/detail/${inserted.insertedId}`)
})


// [Công dụng] Xem chi tiết yêu cầu bàn giao.
fastify.get('/handovers/detail/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const request = await timBanGiaoTheoYeuCau(req, reply)
  if (!request) return
  const flash = req.query.done ? { success: String(req.query.done).slice(0, 200) } : {}
  return reply.view('handover_detail.pug', await taoDuLieuChiTietBanGiao(req, request, flash))
})


// [Công dụng] Admin duyệt: nhận yêu cầu nguyên tử, chuyển khách + dữ liệu liên quan, cập nhật trạng thái tạm vắng/đi làm lại; không có người nhận thì khách về kho chờ.
fastify.post('/handovers/:id/approve', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const request = await timBanGiaoTheoYeuCau(req, reply)
  if (!request) return
  const hienThiLoi = async msg => reply.view('handover_detail.pug', await taoDuLieuChiTietBanGiao(req, request, { error: msg }))
  if (request.status !== TRANG_THAI_BAN_GIAO.CHO_DUYET) return hienThiLoi('Yêu cầu này đã được xử lý trước đó.')

  const body = req.body || {}
  const reviewNote = String(body.reviewNote || '').trim()
  const fromId = request.fromStaffId
  const fromAccount = await db.collection('users').findOne({ _id: fromId })
  const fromName = fromAccount ? (fromAccount.name || fromAccount.username) : (request.fromStaffName || 'Nhân viên')

  const customers = await db.collection('customers').find({ _id: { $in: request.customerIds || [] } }).toArray()
  const targetFor = await xacDinhNguoiNhanBanGiao(db, request, customers)
  const isReturn = request.reasonType === LY_DO_DI_LAM_LAI

  const actionable = customers.filter(c => String(c.assignedTo || '') === String(fromId))
  // Trả khách về chủ cũ thì bắt buộc phải còn chủ cũ. Nghỉ phép / nghỉ việc mà không có người phụ đang làm việc
  // thì KHÔNG báo lỗi nữa: khách về kho chờ admin phân công.
  if (isReturn && actionable.some(c => !targetFor(c))) {
    return hienThiLoi('Có khách hàng không còn chủ cũ hợp lệ để trả về. Hãy từ chối yêu cầu này.')
  }

  // Nhận yêu cầu một cách nguyên tử: 2 admin cùng bấm duyệt thì chỉ 1 người thực hiện được
  const claim = await db.collection('handover_requests').updateOne(
    { _id: request._id, status: TRANG_THAI_BAN_GIAO.CHO_DUYET },
    { $set: { status: TRANG_THAI_BAN_GIAO.DA_DUYET, reviewedBy: chuanHoaObjectId(req.user.id), reviewedByName: req.user.name || req.user.username, reviewedAt: new Date(), reviewNote } }
  )
  if (claim.modifiedCount !== 1) return hienThiLoi('Yêu cầu này vừa được xử lý bởi người khác.')

  let applied = 0
  let pooled = 0
  try {
    const returnedOwners = new Set()
    for (const c of actionable) {
      const target = targetFor(c)
      // Nghỉ phép: nhớ chủ gốc để trả lại (giữ chủ gốc nếu khách đã được chuyển tiếp trước đó)
      const keepReturn = request.reasonType === 'Nghỉ phép' ? (c.returnToStaffId || fromId) : null

      if (!target) {
        const ok = await chuyenKhachVaoKhoCho(db, c, {
          fromId, fromName, reasonType: request.reasonType, returnToStaffId: keepReturn,
          request, approver: req.user, source: 'request_to_pool', note: reviewNote || request.note
        })
        if (ok) { applied++; pooled++ }
        continue
      }

      const update = { $set: { assignedTo: target._id, handoverAt: new Date() }, $unset: { ...TRUONG_KHO_CHO_BO_TRONG } }
      if (keepReturn && String(keepReturn) !== String(target._id)) update.$set.returnToStaffId = keepReturn
      else update.$unset.returnToStaffId = ''
      const res = await db.collection('customers').updateOne(
        { _id: c._id, assignedTo: fromId }, // chỉ chuyển nếu khách vẫn thuộc người bàn giao
        update
      )
      if (res.modifiedCount !== 1) continue
      await chuyenBanGhiKhachHang(db, [c._id], fromId, target._id)
      await ghiNhanBanGiao(db, {
        request, customer: c, fromId, fromName, toId: target._id, toName: target.name || target.username,
        reasonType: request.reasonType, approver: req.user, source: 'request', note: reviewNote || request.note
      })
      if (isReturn) returnedOwners.add(String(target._id))
      applied++
    }

    // Cập nhật trạng thái làm việc: nghỉ phép / nghỉ việc -> tạm vắng; được trả khách về = đã đi làm lại
    if (request.reasonType === 'Nghỉ phép' || request.reasonType === 'Nghỉ việc') {
      await datTrangThaiLamViecNhanVien(db, fromId, NHAN_VIEN_TAM_VANG, { leaveFrom: request.leaveFrom, leaveTo: request.leaveTo })
    }
    for (const ownerId of returnedOwners) await datTrangThaiLamViecNhanVien(db, ownerId, NHAN_VIEN_DANG_LAM)
    await db.collection('handover_requests').updateOne(
      { _id: request._id },
      { $set: { appliedCount: applied, skippedCount: (request.customerIds || []).length - applied, appliedAt: new Date() } }
    )
  } catch (err) {
    fastify.log.error(err)
    if (applied === 0) {
      await db.collection('handover_requests').updateOne(
        { _id: request._id },
        { $set: { status: TRANG_THAI_BAN_GIAO.CHO_DUYET }, $unset: { reviewedBy: '', reviewedByName: '', reviewedAt: '' } }
      )
    }
    return hienThiLoi('Đã xảy ra lỗi khi bàn giao. Vui lòng kiểm tra lại dữ liệu rồi thử lại.')
  }

  const skipped = (request.customerIds || []).length - applied
  const msg = `Đã bàn giao ${applied} khách hàng${pooled ? ` (trong đó ${pooled} khách chuyển về kho chờ admin phân công vì người chăm sóc phụ đang vắng hoặc chưa được chỉ định)` : ''}${skipped ? `, bỏ qua ${skipped} khách (đã đổi người phụ trách hoặc không còn tồn tại)` : ''}.`
  return reply.redirect(`/handovers/detail/${request._id}?done=${encodeURIComponent(msg)}`)
})


// [Công dụng] Admin từ chối yêu cầu (bắt buộc nhập lý do).
fastify.post('/handovers/:id/reject', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const request = await timBanGiaoTheoYeuCau(req, reply)
  if (!request) return
  const reviewNote = String((req.body || {}).reviewNote || '').trim()
  if (!reviewNote) {
    return reply.view('handover_detail.pug', await taoDuLieuChiTietBanGiao(req, request, { error: 'Vui lòng nhập lý do từ chối.' }))
  }
  await fastify.mongo.db.collection('handover_requests').updateOne(
    { _id: request._id, status: TRANG_THAI_BAN_GIAO.CHO_DUYET },
    { $set: { status: TRANG_THAI_BAN_GIAO.TU_CHOI, reviewedBy: chuanHoaObjectId(req.user.id), reviewedByName: req.user.name || req.user.username, reviewedAt: new Date(), reviewNote } }
  )
  return reply.redirect(`/handovers/detail/${request._id}`)
})


// [Công dụng] Người gửi hủy yêu cầu đang chờ duyệt.
fastify.post('/handovers/:id/cancel', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const request = await timBanGiaoTheoYeuCau(req, reply)
  if (!request) return
  await fastify.mongo.db.collection('handover_requests').updateOne(
    { _id: request._id, status: TRANG_THAI_BAN_GIAO.CHO_DUYET },
    { $set: { status: TRANG_THAI_BAN_GIAO.DA_HUY, reviewedAt: new Date(), reviewNote: 'Người gửi đã hủy yêu cầu' } }
  )
  return reply.redirect('/handovers')
})


// ---------- Lịch sử bàn giao ----------
// [Công dụng] Lịch sử các lần bàn giao khách, có tìm kiếm.
fastify.get('/handovers/history', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const me = chuanHoaObjectId(req.user.id)
  const keyword = String(req.query.keyword || '').trim()
  const regex = taoRegexChuaTuKhoa(keyword)
  const filter = req.user.role === 'admin' ? {} : { $or: [{ fromStaffId: me }, { toStaffId: me }] }
  if (regex) {
    const search = { $or: [{ customerName: regex }, { customerCode: regex }, { fromStaffName: regex }, { toStaffName: regex }, { requestCode: regex }] }
    filter.$and = [search]
  }
  const logs = await db.collection('handover_logs').find(filter).sort({ createdAt: -1 }).limit(500).toArray()
  return reply.view('handover_history.pug', {
    user: req.user, keyword,
    logs: logs.map(l => ({ ...l, createdAtText: dinhDangNgayGio(l.createdAt) }))
  })
})


// [Công dụng] Trang 'Khách chờ admin phân công'.
fastify.get('/handovers/pool', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const overview = await taoTongQuanKhoCho(fastify.mongo.db)
  return reply.view('handover_pool.pug', {
    user: req.user, ...overview,
    success: req.query.done ? String(req.query.done).slice(0, 300) : null,
    error: req.query.error ? String(req.query.error).slice(0, 300) : null
  })
})


// [Công dụng] Hàm tiện ích chuyển về trang kho chờ kèm thông báo thành công/lỗi.
const chuyenHuongKhoCho = (reply, kind, msg) => reply.redirect(`/handovers/pool?${kind}=${encodeURIComponent(msg)}`)

const capNhatBoTrongKhoCho = extra => ({ ...TRUONG_KHO_CHO_BO_TRONG, ...extra })


// Admin chọn nhân viên nhận các khách trong kho (tạm thời: vẫn nhớ chủ gốc để trả lại; vĩnh viễn: bỏ liên kết chủ gốc)
// [Công dụng] Admin chọn nhân viên nhận khách trong kho (tạm thời hoặc vĩnh viễn).
fastify.post('/handovers/pool/assign', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const toId = chuanHoaObjectId(body.toStaffId)
  const target = toId ? await db.collection('users').findOne({ _id: toId, role: { $in: VAI_TRO_NOI_BO } }) : null
  if (!target) return chuyenHuongKhoCho(reply, 'error', 'Vui lòng chọn nhân viên nhận khách.')
  if (!nhanVienDangLamViec(target)) return chuyenHuongKhoCho(reply, 'error', 'Nhân viên được chọn đang tạm vắng, hãy chọn người khác.')

  const idList = [...new Set(chuyenThanhMang(body.customerIds).map(chuanHoaObjectId).filter(Boolean).map(String))].map(id => new ObjectId(id))
  if (!idList.length) return chuyenHuongKhoCho(reply, 'error', 'Vui lòng chọn ít nhất 1 khách hàng.')

  const permanent = body.mode === 'permanent'
  const customers = await db.collection('customers').find({ _id: { $in: idList }, pendingReassign: true, assignedTo: null }).toArray()
  const targetName = target.name || target.username
  let applied = 0
  for (const c of customers) {
    const update = { $set: { assignedTo: target._id, handoverAt: new Date() }, $unset: capNhatBoTrongKhoCho() }
    if (permanent || (c.returnToStaffId && String(c.returnToStaffId) === String(target._id))) update.$unset.returnToStaffId = ''
    const res = await db.collection('customers').updateOne({ _id: c._id, pendingReassign: true, assignedTo: null }, update)
    if (res.modifiedCount !== 1) continue
    await chuyenBanGhiKhachHang(db, [c._id], null, target._id)
    await ghiNhanBanGiao(db, {
      request: null, customer: c, fromId: null, fromName: TEN_KHO_CHO_PHAN_CONG, toId: target._id, toName: targetName,
      reasonType: 'Admin phân công lại', approver: req.user, source: 'pool_assign',
      note: permanent ? 'Phân công vĩnh viễn' : 'Phân công tạm thời (sẽ trả về chủ cũ khi họ đi làm lại)'
    })
    applied++
  }
  return chuyenHuongKhoCho(reply, 'done', `Đã giao ${applied} khách cho ${targetName}${permanent ? ' (vĩnh viễn)' : ' (tạm thời)'}.`)
})


// Chủ cũ đã đi làm lại -> admin xác nhận trả toàn bộ khách (đang ở người giữ hộ hoặc trong kho) về chủ cũ
// [Công dụng] Chủ cũ đã đi làm lại -> admin xác nhận trả toàn bộ khách về chủ cũ.
fastify.post('/handovers/pool/return/:ownerId', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const ownerId = chuanHoaObjectId(req.params.ownerId)
  const owner = ownerId ? await db.collection('users').findOne({ _id: ownerId, role: { $in: VAI_TRO_NOI_BO } }) : null
  if (!owner) return chuyenHuongKhoCho(reply, 'error', 'Không tìm thấy nhân viên.')
  if (!nhanVienDangLamViec(owner)) return chuyenHuongKhoCho(reply, 'error', 'Nhân viên này vẫn đang tạm vắng, chưa thể trả khách.')

  const ownerName = owner.name || owner.username
  const customers = await db.collection('customers').find({ returnToStaffId: owner._id }).toArray()
  const names = await layBanDoTenNhanVien(db, customers.map(c => c.assignedTo))
  let applied = 0
  for (const c of customers) {
    const from = c.assignedTo || null
    if (from && String(from) === String(owner._id)) { // đã ở đúng chủ cũ, chỉ dọn dấu vết
      await db.collection('customers').updateOne({ _id: c._id }, { $unset: capNhatBoTrongKhoCho({ returnToStaffId: '' }) })
      continue
    }
    const res = await db.collection('customers').updateOne(
      { _id: c._id, assignedTo: from },
      { $set: { assignedTo: owner._id, handoverAt: new Date() }, $unset: capNhatBoTrongKhoCho({ returnToStaffId: '' }) }
    )
    if (res.modifiedCount !== 1) continue
    await chuyenBanGhiKhachHang(db, [c._id], from, owner._id)
    await ghiNhanBanGiao(db, {
      request: null, customer: c, fromId: from, fromName: from ? (names.get(String(from)) || 'Nhân viên giữ hộ') : TEN_KHO_CHO_PHAN_CONG,
      toId: owner._id, toName: ownerName, reasonType: LY_DO_DI_LAM_LAI, approver: req.user, source: 'pool_return',
      note: 'Admin xác nhận trả khách khi chuyên quản đi làm lại'
    })
    applied++
  }
  return chuyenHuongKhoCho(reply, 'done', `Đã trả ${applied} khách về ${ownerName}.`)
})


// Chuyên quản còn vắng nhưng người phụ đã đi làm lại -> admin xác nhận giao khách trong kho cho người phụ giữ hộ
// [Công dụng] Chuyên quản còn vắng nhưng người phụ đã đi làm lại -> giao khách cho người phụ giữ hộ.
fastify.post('/handovers/pool/backup/:ownerId', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const ownerId = chuanHoaObjectId(req.params.ownerId)
  const owner = ownerId ? await db.collection('users').findOne({ _id: ownerId, role: { $in: VAI_TRO_NOI_BO } }) : null
  if (!owner) return chuyenHuongKhoCho(reply, 'error', 'Không tìm thấy nhân viên.')
  if (nhanVienDangLamViec(owner)) return chuyenHuongKhoCho(reply, 'error', 'Chuyên quản đã đi làm lại, hãy dùng nút "Trả khách về chủ cũ".')
  const backup = await layTaiKhoanNguoiPhu(db, owner)
  if (!backup || !nhanVienDangLamViec(backup)) return chuyenHuongKhoCho(reply, 'error', 'Nhân viên chăm sóc phụ chưa sẵn sàng (đang vắng hoặc chưa được chỉ định).')

  const backupName = backup.name || backup.username
  // Mọi khách còn mang dấu "chủ gốc = chuyên quản đang vắng" mà chưa ở người phụ (đang trong kho hoặc ở người giữ hộ khác)
  const customers = await db.collection('customers').find({ returnToStaffId: owner._id, assignedTo: { $ne: backup._id } }).toArray()
  const names = await layBanDoTenNhanVien(db, customers.map(c => c.assignedTo))
  let applied = 0
  for (const c of customers) {
    const from = c.assignedTo || null
    const res = await db.collection('customers').updateOne(
      { _id: c._id, assignedTo: from },
      { $set: { assignedTo: backup._id, handoverAt: new Date() }, $unset: capNhatBoTrongKhoCho() } // vẫn giữ returnToStaffId = chuyên quản
    )
    if (res.modifiedCount !== 1) continue
    await chuyenBanGhiKhachHang(db, [c._id], from, backup._id)
    await ghiNhanBanGiao(db, {
      request: null, customer: c, fromId: from, fromName: from ? (names.get(String(from)) || 'Nhân viên giữ hộ') : TEN_KHO_CHO_PHAN_CONG,
      toId: backup._id, toName: backupName, reasonType: 'Nghỉ phép', approver: req.user, source: 'pool_backup',
      note: 'Nhân viên chăm sóc phụ đã đi làm lại, giữ hộ khách của chuyên quản đang vắng'
    })
    applied++
  }
  return chuyenHuongKhoCho(reply, 'done', `Đã giao ${applied} khách cho ${backupName} giữ hộ ${owner.name || owner.username}.`)
})


// Đổi trạng thái làm việc. Admin: đổi cho bất kỳ ai. Nhân viên: chỉ tự báo "đã đi làm lại" cho chính mình.
// Đặt "tạm vắng" bằng tay KHÔNG tự chuyển khách - muốn chuyển khách hãy tạo yêu cầu bàn giao.
// [Công dụng] Đổi trạng thái làm việc: admin đổi cho bất kỳ ai; nhân viên chỉ tự báo 'đã đi làm lại'. Đặt tạm vắng không tự chuyển khách.
fastify.post('/staff/availability/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const id = chuanHoaObjectId(req.params.id)
  const status = body.status === NHAN_VIEN_TAM_VANG ? NHAN_VIEN_TAM_VANG : NHAN_VIEN_DANG_LAM
  const isSelf = !!id && String(id) === String(req.user.id)
  if (req.user.role !== 'admin' && !(isSelf && status === NHAN_VIEN_DANG_LAM)) {
    return reply.status(403).send('❌ Bạn không có quyền thực hiện hành động này')
  }
  const account = id ? await db.collection('users').findOne({ _id: id, role: { $in: VAI_TRO_NOI_BO } }) : null
  if (!account) return reply.status(404).send('❌ Không tìm thấy tài khoản nhân viên')

  if (status === NHAN_VIEN_TAM_VANG) await datTrangThaiLamViecNhanVien(db, id, NHAN_VIEN_TAM_VANG, { leaveFrom: chuyenChuoiNgayCucBo(new Date()), leaveTo: '' })
  else await datTrangThaiLamViecNhanVien(db, id, NHAN_VIEN_DANG_LAM)

  const back = typeof body.back === 'string' && /^\/[^/\\]/.test(body.back) ? body.back : '/dashboard'
  return reply.redirect(back)
})
