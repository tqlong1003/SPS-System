//====== Khiếu nại khách hàng: hằng số, giờ làm việc, phân tích form, lọc theo quyền.======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI, DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI } = require('../cau_hinh/quy_dinh')
const { layKhachHangCuaToi } = require('./portal')
const { chuanHoaObjectId, dinhDangNgayGio } = require('../tien_ich/helpers')


// [Công dụng] Luồng trạng thái khiếu nại: Mới gửi -> Đã xác nhận -> Đang xử lý -> Hoàn thành -> Đã đóng; khách chỉ sửa/xóa khi còn 'Mới gửi'.
const TRANG_THAI_KHIEU_NAI = {
  MOI_GUI: 'Mới gửi',
  DA_XAC_NHAN: 'Đã xác nhận',
  DANG_XU_LY: 'Đang xử lý',
  HOAN_THANH: 'Hoàn thành',
  DA_DONG: 'Đã đóng'
}

const DANH_SACH_TRANG_THAI_KHIEU_NAI = Object.values(TRANG_THAI_KHIEU_NAI)

// [Công dụng] Phân loại khiếu nại và giới hạn độ dài tiêu đề/nội dung/ghi chú xử lý.
const PHAN_LOAI_KHIEU_NAI = [
  'Chất lượng sản phẩm',
  'Bảo hành / sửa chữa',
  'Thái độ phục vụ',
  'Giao hàng',
  'Thanh toán / giá',
  'Khác'
]


// Các bước xử lý của nhân viên: mỗi bước chỉ chạy được khi khiếu nại đang ở đúng trạng thái "from"
// [Công dụng] Các bước xử lý của nhân viên; mỗi bước chỉ chạy được khi khiếu nại đang ở đúng trạng thái 'from' (đi đúng thứ tự).
const HANH_DONG_KHIEU_NAI = {
  confirm: { from: TRANG_THAI_KHIEU_NAI.MOI_GUI, to: TRANG_THAI_KHIEU_NAI.DA_XAC_NHAN, label: 'Xác nhận khiếu nại', requireNote: false },
  process: { from: TRANG_THAI_KHIEU_NAI.DA_XAC_NHAN, to: TRANG_THAI_KHIEU_NAI.DANG_XU_LY, label: 'Bắt đầu xử lý', requireNote: false },
  complete: { from: TRANG_THAI_KHIEU_NAI.DANG_XU_LY, to: TRANG_THAI_KHIEU_NAI.HOAN_THANH, label: 'Hoàn thành xử lý', requireNote: true },
  close: { from: TRANG_THAI_KHIEU_NAI.HOAN_THANH, to: TRANG_THAI_KHIEU_NAI.DA_DONG, label: 'Đóng khiếu nại', requireNote: false }
}


// ---------- Giờ làm việc & tự động phản hồi khiếu nại ngoài giờ ----------
// Giờ hành chính 8h-18h, tính theo giờ Việt Nam (không phụ thuộc múi giờ của máy chủ).
// [Công dụng] Giờ làm việc 8h-18h theo giờ Việt Nam, không phụ thuộc múi giờ máy chủ.
const GIO_BAT_DAU_LAM_VIEC = 8

const GIO_KET_THUC_LAM_VIEC = 18

const MUI_GIO_LAM_VIEC = 'Asia/Ho_Chi_Minh'


// [Công dụng] Lấy giờ hiện tại theo múi giờ Việt Nam.
function layGioVietNam(date = new Date()) {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: MUI_GIO_LAM_VIEC, hour: 'numeric', hourCycle: 'h23' }).format(date)
  return Number(hour)
}


// Trả về nội dung tự động phản hồi nếu khiếu nại gửi NGOÀI giờ làm việc, ngược lại trả về null.
// [Công dụng] Trả nội dung tự động phản hồi nếu khiếu nại gửi NGOÀI giờ làm việc, trong giờ thì trả null.
function layPhanHoiNgoaiGio(date = new Date()) {
  const hour = layGioVietNam(date)
  if (hour >= GIO_BAT_DAU_LAM_VIEC && hour < GIO_KET_THUC_LAM_VIEC) return null
  const when = hour < GIO_BAT_DAU_LAM_VIEC ? 'hôm nay' : 'ngày mai'
  return `Chúng tôi đã nhận khiếu nại của bạn. Do khiếu nại được gửi ngoài giờ làm việc (${GIO_BAT_DAU_LAM_VIEC}h–${GIO_KET_THUC_LAM_VIEC}h) nên khiếu nại sẽ được phản hồi trong giờ làm việc ${when}. Xin lỗi quý khách vì sự bất tiện này.`
}


// Nhân viên thấy khiếu nại của khách mình phụ trách + khiếu nại chưa có người phụ trách
// (để có người nhận). Admin thấy tất cả.
// [Công dụng] Bộ lọc khiếu nại nhân viên được thấy: của khách mình phụ trách + khiếu nại chưa có người nhận; admin thấy tất cả.
function boLocKhieuNaiTheoNhanVien(req) {
  if (req.user.role === 'admin') return {}
  return { $or: [{ assignedTo: chuanHoaObjectId(req.user.id) }, { assignedTo: null }] }
}


// [Công dụng] Kiểm tra nhân viên có quyền xử lý khiếu nại này không.
function nhanVienCoQuyenXemKhieuNai(req, complaint) {
  if (req.user.role === 'admin') return true
  return !complaint.assignedTo || complaint.assignedTo.toString() === String(req.user.id)
}


// [Công dụng] Chuẩn bị dữ liệu 1 khiếu nại để hiển thị (mã đơn, ngày giờ, lịch sử xử lý).
function khieuNaiChoXem(c, orderCode) {
  return {
    ...c,
    orderCode: orderCode || '',
    createdAtText: dinhDangNgayGio(c.createdAt),
    updatedAtText: dinhDangNgayGio(c.updatedAt),
    history: (c.history || []).map(h => ({ ...h, atText: dinhDangNgayGio(h.at) }))
  }
}


// [Công dụng] Gắn mã đơn hàng liên quan vào danh sách khiếu nại để hiển thị.
async function khieuNaiKemMaDon(db, complaints) {
  const orderIds = [...new Set(complaints.filter(c => c.orderId).map(c => String(c.orderId)))]
    .map(id => new ObjectId(id))
  const orders = orderIds.length
    ? await db.collection('orders').find({ _id: { $in: orderIds } }, { projection: { orderCode: 1 } }).toArray()
    : []
  const codeById = new Map(orders.map(o => [o._id.toString(), o.orderCode]))
  return complaints.map(c => khieuNaiChoXem(c, c.orderId ? codeById.get(String(c.orderId)) : ''))
}


// Đơn hàng đã xác nhận của khách (để khách chọn đơn liên quan khi khiếu nại)
// [Công dụng] Lấy đơn đã xác nhận của khách để khách chọn đơn liên quan khi khiếu nại.
async function layLuaChonDonHangKhieuNai(db, customer) {
  const orders = await db.collection('orders')
    .find({ customerId: customer._id, status: 'confirmed' })
    .sort({ createdAt: -1 }).toArray()
  return orders.map(o => ({
    _id: o._id,
    label: `${o.orderCode} - ${(o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')}`
  }))
}


// Đọc + kiểm tra dữ liệu form của khách. Trả về { data } hoặc { error, form }.
// [Công dụng] Đọc và kiểm tra dữ liệu form khiếu nại (độ dài, đơn hàng phải là của chính khách).
async function phanTichFormKhieuNai(db, customer, body) {
  const form = {
    category: PHAN_LOAI_KHIEU_NAI.includes(body.category) ? body.category : 'Khác',
    orderId: String(body.orderId || ''),
    title: String(body.title || '').trim(),
    content: String(body.content || '').trim()
  }
  if (!form.title) return { error: 'Vui lòng nhập tiêu đề khiếu nại!', form }
  if (form.title.length > DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI) return { error: `Tiêu đề tối đa ${DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI} ký tự!`, form }
  if (!form.content) return { error: 'Vui lòng mô tả nội dung khiếu nại!', form }
  if (form.content.length > DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI) return { error: `Nội dung tối đa ${DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI} ký tự!`, form }

  // Đơn hàng liên quan (không bắt buộc) phải là đơn của CHÍNH khách này
  let orderId = null
  if (form.orderId) {
    const oid = chuanHoaObjectId(form.orderId)
    const order = oid ? await db.collection('orders').findOne({ _id: oid, customerId: customer._id }) : null
    if (!order) return { error: 'Đơn hàng được chọn không hợp lệ!', form }
    orderId = order._id
  }
  return { data: { category: form.category, orderId, title: form.title, content: form.content } }
}


// ---------- PHÍA KHÁCH HÀNG ----------
// [Công dụng] Thông báo lỗi khi tài khoản chưa liên kết hồ sơ khách. Tiếp theo là các route phía KHÁCH HÀNG của khiếu nại.
const THONG_BAO_CHUA_LIEN_KET_KHACH_HANG = '❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.'


// Lấy khiếu nại của CHÍNH khách đang đăng nhập (customerId lấy từ DB, không nhận từ URL/form)
// [Công dụng] Lấy khiếu nại của CHÍNH khách đang đăng nhập (chặn xem khiếu nại của người khác).
async function timKhieuNaiCuaToi(req) {
  const customer = await layKhachHangCuaToi(req)
  const id = chuanHoaObjectId(req.params.id)
  if (!customer || !id) return { customer, complaint: null }
  const complaint = await fastify.mongo.db.collection('complaints').findOne({ _id: id, customerId: customer._id })
  return { customer, complaint }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  DANH_SACH_TRANG_THAI_KHIEU_NAI,
  HANH_DONG_KHIEU_NAI,
  PHAN_LOAI_KHIEU_NAI,
  THONG_BAO_CHUA_LIEN_KET_KHACH_HANG,
  TRANG_THAI_KHIEU_NAI,
  boLocKhieuNaiTheoNhanVien,
  khieuNaiKemMaDon,
  layLuaChonDonHangKhieuNai,
  layPhanHoiNgoaiGio,
  nhanVienCoQuyenXemKhieuNai,
  phanTichFormKhieuNai,
  timKhieuNaiCuaToi
}
