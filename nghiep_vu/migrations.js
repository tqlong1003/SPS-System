// =======Chuyển đổi dữ liệu cũ và tạo chỉ mục (chạy khi khởi động server).=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { CHUC_VU_NHAN_VIEN, VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { NHAN_VIEN_TAM_VANG, TRANG_THAI_BAN_GIAO, datTrangThaiLamViecNhanVien, layBanDoNhanVienHopLe } = require('./handover')



// [Công dụng] Chạy khi khởi động: đồng bộ chức vụ về chức vụ duy nhất 'Nhân viên'.
async function chuyenDoiChucVuNhanVien() {
  try {
    const result = await fastify.mongo.db.collection('employees').updateMany(
      { position: { $ne: CHUC_VU_NHAN_VIEN } },
      { $set: { position: CHUC_VU_NHAN_VIEN } }
    )
    if (result.modifiedCount) {
      console.log(`Đã chuẩn hóa chức vụ "${CHUC_VU_NHAN_VIEN}" cho ${result.modifiedCount} hồ sơ nhân viên`)
    }
  } catch (err) {
    fastify.log.error(err)
  }
}


// [Công dụng] Tạo index cho bảng người nhận thông báo (mỗi khách chỉ 1 bản ghi / thông báo, truy vấn nhanh).
async function damBaoChiMucThongBao() {
  try {
    const col = fastify.mongo.db.collection('announcement_recipients')
    // Mỗi khách chỉ nhận 1 bản ghi cho mỗi thông báo
    await col.createIndex({ announcementId: 1, customerId: 1 }, { unique: true })
    await col.createIndex({ customerId: 1, createdAt: -1 })
  } catch (err) {
    fastify.log.error(err)
  }
}


// Dữ liệu cũ: nhân viên đang có khách bị giữ hộ (returnToStaffId) chắc chắn đang nghỉ phép -> đánh dấu tạm vắng một lần.
// [Công dụng] Chạy khi khởi động: nhân viên đang có khách bị giữ hộ chắc chắn đang nghỉ phép -> đánh dấu tạm vắng (dữ liệu cũ).
async function chuyenDoiTrangThaiLamViec() {
  try {
    const db = fastify.mongo.db
    const ownerIds = await db.collection('customers').distinct('returnToStaffId', { returnToStaffId: { $exists: true, $ne: null } })
    for (const id of ownerIds) {
      const account = await db.collection('users').findOne({ _id: id, role: { $in: VAI_TRO_NOI_BO } })
      if (!account || account.availability) continue
      const last = await db.collection('handover_requests')
        .find({ fromStaffId: id, reasonType: 'Nghỉ phép', status: TRANG_THAI_BAN_GIAO.DA_DUYET }).sort({ reviewedAt: -1 }).limit(1).toArray()
      await datTrangThaiLamViecNhanVien(db, id, NHAN_VIEN_TAM_VANG, { leaveFrom: last[0] ? last[0].leaveFrom : '', leaveTo: last[0] ? last[0].leaveTo : '' })
    }
  } catch (err) {
    fastify.log.error(err)
  }
}


// Chuyển dữ liệu cũ (nhân viên phụ theo từng khách) lên cấp nhân viên. Chạy lại nhiều lần vẫn an toàn:
// nhân viên nào đã có backupStaffId thì bỏ qua; mỗi nhân viên lấy người phụ xuất hiện nhiều nhất trong các khách của họ.
// [Công dụng] Chạy khi khởi động: chuyển dữ liệu cũ (nhân viên phụ theo từng khách) lên cấp nhân viên; chạy lại nhiều lần vẫn an toàn.
async function chuyenDoiNguoiPhuLenCapNhanVien() {
  try {
    const db = fastify.mongo.db
    const customersCol = db.collection('customers')
    const old = await customersCol.find({ backupStaffId: { $exists: true } }, { projection: { assignedTo: 1, backupStaffId: 1 } }).toArray()
    if (!old.length) return
    const counts = new Map() // owner -> Map(backup -> n)
    for (const c of old) {
      if (!c.assignedTo || !c.backupStaffId) continue
      const o = String(c.assignedTo)
      if (!counts.has(o)) counts.set(o, new Map())
      const m = counts.get(o)
      m.set(String(c.backupStaffId), (m.get(String(c.backupStaffId)) || 0) + 1)
    }
    for (const [owner, m] of counts) {
      const user = await db.collection('users').findOne({ _id: new ObjectId(owner) })
      if (!user || user.backupStaffId || !VAI_TRO_NOI_BO.includes(user.role)) continue
      const sorted = [...m.entries()].sort((a, b) => b[1] - a[1])
      const valid = (await layBanDoNhanVienHopLe(db, [sorted[0][0]])).get(sorted[0][0])
      if (!valid || String(valid._id) === owner) continue
      await db.collection('users').updateOne({ _id: user._id }, { $set: { backupStaffId: valid._id } })
      if (sorted.length > 1) fastify.log.warn(`Migration backup: ${user.username} có ${sorted.length} người phụ khác nhau, chọn người xuất hiện nhiều nhất`)
    }
    // Khách đang được giữ hộ (cũ: backupStaffId = chủ cũ khi nghỉ phép) -> returnToStaffId
    await customersCol.updateMany({ backupStaffId: { $ne: null, $exists: true }, returnToStaffId: { $exists: false }, handoverAt: { $exists: true } },
      [{ $set: { returnToStaffId: '$backupStaffId' } }])
    await customersCol.updateMany({ backupStaffId: { $exists: true } }, { $unset: { backupStaffId: '' } })
  } catch (err) {
    fastify.log.error(err)
  }
}


// [Công dụng] Tạo index tăng tốc truy vấn lịch sử và yêu cầu bàn giao.
async function damBaoChiMucBanGiao() {
  try {
    await fastify.mongo.db.collection('handover_logs').createIndex({ customerId: 1, createdAt: -1 })
    await fastify.mongo.db.collection('handover_requests').createIndex({ status: 1, createdAt: -1 })
  } catch (err) {
    fastify.log.error(err)
  }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  chuyenDoiChucVuNhanVien,
  chuyenDoiNguoiPhuLenCapNhanVien,
  chuyenDoiTrangThaiLamViec,
  damBaoChiMucBanGiao,
  damBaoChiMucThongBao
}
