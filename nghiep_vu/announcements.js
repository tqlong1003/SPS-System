// ========Thông báo tới khách hàng: hằng số, kiểm tra quyền, form, đếm chưa đọc.========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO, DO_DAI_TOI_DA_TIEU_DE_THONG_BAO } = require('../cau_hinh/quy_dinh')
const { chuanHoaObjectId, chuyenChuoiNgayCucBo, dinhDangNgay, dinhDangNgayGio } = require('../tien_ich/helpers')


// Admin / Nhân viên soạn thông báo (chương trình tri ân, khuyến mãi, sản phẩm mới...) và gửi
// tới khách hàng. Dữ liệu gồm 2 collection:
//   - announcements:           nội dung thông báo (1 bản ghi / lần gửi)
//   - announcement_recipients: mỗi khách nhận 1 bản ghi (readAt = null khi chưa đọc), nhờ vậy
//                              khách thấy "chưa đọc" và người gửi thống kê được số khách đã đọc.
// Phạm vi gửi (do SERVER ép theo vai trò, không tin dữ liệu từ form):
//   - Admin:     toàn bộ khách hàng.
//   - Nhân viên: chỉ khách hàng do mình phụ trách.
// Chỉ khách hàng ĐÃ CÓ TÀI KHOẢN đăng nhập (customers.userId) mới nhận được thông báo.

// [Công dụng] Cấu hình thông báo gửi khách (tri ân, khuyến mãi, sản phẩm mới...): loại, đối tượng nhận, giới hạn độ dài. Phạm vi gửi do SERVER ép theo vai trò; chỉ khách đã có tài khoản mới nhận được.
const LOAI_THONG_BAO = ['Chương trình tri ân', 'Khuyến mãi', 'Sản phẩm mới', 'Thông báo chung']

const DOI_TUONG_THONG_BAO = ['all', 'birthday'] // all = toàn bộ trong phạm vi quyền | birthday = sinh nhật tháng này


// Số thông báo chưa đọc của khách (hiển thị trên menu bên trái, nạp trong hook reply.view)
// [Công dụng] Đếm thông báo chưa đọc của khách để hiện huy hiệu trên menu.
async function demThongBaoChuaDoc(userId) {
  try {
    const db = fastify.mongo.db
    const id = chuanHoaObjectId(userId)
    if (!id) return 0
    const customer = await db.collection('customers').findOne({ userId: id }, { projection: { _id: 1 } })
    if (!customer) return 0
    return await db.collection('announcement_recipients').countDocuments({ customerId: customer._id, readAt: null })
  } catch (err) {
    fastify.log.error(err)
    return 0 // lỗi truy vấn không được làm hỏng cả trang
  }
}


// [Công dụng] Tạo chữ mô tả đối tượng nhận thông báo theo vai trò người gửi.
function vanBanDoiTuongThongBao(req, audience) {
  const scope = req.user.role === 'admin' ? 'Tất cả khách hàng' : 'Khách hàng tôi phụ trách'
  return audience === 'birthday' ? `${scope} có sinh nhật tháng ${new Date().getMonth() + 1}` : scope
}


// [Công dụng] Dữ liệu dùng chung cho form soạn thông báo.
function duLieuFormThongBao(req, form, error) {
  return {
    user: req.user,
    error: error || null,
    form: form || {},
    types: LOAI_THONG_BAO,
    audienceOptions: [
      { value: 'all', label: vanBanDoiTuongThongBao(req, 'all') },
      { value: 'birthday', label: vanBanDoiTuongThongBao(req, 'birthday') }
    ],
    titleMax: DO_DAI_TOI_DA_TIEU_DE_THONG_BAO,
    contentMax: DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO,
    minDate: chuyenChuoiNgayCucBo(new Date())
  }
}


// [Công dụng] Chuẩn bị dữ liệu 1 thông báo để hiển thị (ngày giờ, hạn áp dụng, đã hết hạn chưa).
function thongBaoChoXem(a) {
  return {
    ...a,
    createdAtText: dinhDangNgayGio(a.createdAt),
    validUntilText: a.validUntil ? dinhDangNgay(a.validUntil) : '',
    expired: !!a.validUntil && a.validUntil < chuyenChuoiNgayCucBo(new Date())
  }
}


// Admin xem/xóa mọi thông báo; nhân viên chỉ thao tác trên thông báo do chính mình gửi
// [Công dụng] Admin quản lý mọi thông báo; nhân viên chỉ thông báo do chính mình gửi.
function coQuyenQuanLyThongBao(req, announcement) {
  if (req.user.role === 'admin') return true
  return !!announcement.createdBy && announcement.createdBy.toString() === String(req.user.id)
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  DOI_TUONG_THONG_BAO,
  LOAI_THONG_BAO,
  coQuyenQuanLyThongBao,
  demThongBaoChuaDoc,
  duLieuFormThongBao,
  thongBaoChoXem,
  vanBanDoiTuongThongBao
}
