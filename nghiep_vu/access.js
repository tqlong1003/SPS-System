//======== Phạm vi quyền dữ liệu: ai được xem/sửa bản ghi nào, xác định người phụ trách.=======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { chuanHoaObjectId } = require('../tien_ich/helpers')


//  Bộ lọc phân quyền dữ liệu: admin thấy tất cả, nhân viên chỉ thấy bản ghi được giao cho mình (assignedTo).
function boLocPhamVi(req, field = 'assignedTo') {
  if (req.user.role === 'admin') return {}
  return { [field]: chuanHoaObjectId(req.user.id) }
}


// Kiểm tra quyền thao tác trên đơn hàng/phiếu bảo hành: admin luôn được, nhân viên chỉ trên bản ghi gán cho chính mình.
function coQuyenThaoTacBanGhi(req, record) {
  if (!record) return false
  if (req.user.role === 'admin') return true
  return record.assignedTo && record.assignedTo.toString() === String(req.user.id)
}


// Kiểm tra quyền truy cập khách hàng: admin thao tác được tết , khách đã gán nhân viên khác thì bị chặn.
function coQuyenTruyCapKhachHang(req, customer) {
  if (req.user.role === 'admin') return true
  return !customer.assignedTo || customer.assignedTo.toString() === String(req.user.id)
}


// Lấy danh sách nhân viên mà người này đang là nhân viên chăm sóc PHỤ (để thấy khách của họ).
async function layIdNhanVienDuocKiemNhiem(db, staffId) {
  const id = chuanHoaObjectId(staffId)
  if (!id) return []
  const list = await db.collection('users').find({ backupStaffId: id, role: { $in: VAI_TRO_NOI_BO } }, { projection: { _id: 1 } }).toArray()
  return list.map(u => u._id)
}


// Kiểm tra nhân viên phụ hợp lệ (tài khoản nội bộ, khác chính nhân viên chuyên quản), trả ObjectId hoặc null.
async function xacDinhNhanVienPhu(db, rawId, primaryId) {
  const id = chuanHoaObjectId(rawId)
  if (!id) return null
  if (primaryId && String(primaryId) === String(id)) return null
  const account = await db.collection('users').findOne({ _id: id, role: { $in: VAI_TRO_NOI_BO } })
  return account ? account._id : null
}


// Xác định người sở hữu đơn/phiếu bảo hành: phải là nhân viên phụ trách khách đó, không phải người vừa bấm tạo.
async function xacDinhNguoiPhuTrach(db, customerId, fallbackUserId) {
  if (customerId) {
    const customer = await db.collection('customers').findOne({ _id: chuanHoaObjectId(customerId) })
    if (customer && customer.assignedTo) return customer.assignedTo
  }
  return chuanHoaObjectId(fallbackUserId)
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().
module.exports = {
  boLocPhamVi,
  coQuyenThaoTacBanGhi,
  coQuyenTruyCapKhachHang,
  layIdNhanVienDuocKiemNhiem,
  xacDinhNguoiPhuTrach,
  xacDinhNhanVienPhu
}
