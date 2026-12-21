// ================= QUY ĐỊNH & GIỚI HẠN CỦA HỆ THỐNG =================
// Mọi con số giới hạn (độ dài, số lượng, dung lượng) và mẫu kiểm tra (số điện thoại, email...) nằm ở đây.
// Muốn đổi quy định nào thì sửa MỘT chỗ duy nhất tại file này, các chức năng khác tự áp dụng theo.
// Lưu ý: ô nhập trong file .pug (maxlength, pattern) đang tự khai báo riêng ở register.pug; nếu đổi quy định ở đây thì kiểm tra lại file .pug đó.

// ---------- Tài khoản ----------
const DO_DAI_TEN_DANG_NHAP_TOI_THIEU = 3   // tên đăng nhập tối thiểu 3 ký tự
const DO_DAI_MAT_KHAU_TOI_THIEU = 6        // mật khẩu tối thiểu 6 ký tự

// ---------- Mẫu kiểm tra dữ liệu nhập ----------
// Số điện thoại: 9-12 chữ số, cho phép dấu + ở đầu (dấu cách, chấm, gạch ngang được bỏ đi trước khi kiểm tra).
const MAU_SO_DIEN_THOAI = /^\+?\d{9,12}$/
const MAU_KY_TU_BO_KHI_KIEM_TRA_SDT = /[\s.\-]/g
const MAU_EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const MAU_NGAY = /^\d{4}-\d{2}-\d{2}$/     // dạng yyyy-mm-dd

// ---------- Thông báo tới khách hàng ----------
const DO_DAI_TOI_DA_TIEU_DE_THONG_BAO = 150
const DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO = 3000

// ---------- Khiếu nại ----------
const DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI = 150
const DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI = 2000
const DO_DAI_TOI_DA_GHI_CHU_KHIEU_NAI = 1000  // ghi chú xử lý của nhân viên

// ---------- Sản phẩm / kho ----------
const NGUONG_SAP_HET_HANG = 5              // tồn kho <= 5 thì cảnh báo "sắp hết hàng"

// ---------- Tải file & nhập Excel ----------
const DUNG_LUONG_FILE_TOI_DA_BYTE = 5 * 1024 * 1024  // 5MB mỗi file tải lên (nếu đổi, sửa luôn thông báo "tối đa 5MB" ở chuc_nang/product_import.js)
const SO_FILE_TOI_DA_MOI_LAN_TAI = 1
const SO_DONG_TOI_DA = 2000                // tối đa 2000 dòng dữ liệu mỗi file Excel
const SO_LOI_NHAP_HIEN_THI = 100           // số lỗi hiển thị sau khi nhập
const SO_LOI_NHAP_LUU_TOI_DA = 500         // số dòng lỗi tối đa lưu kèm mỗi bản ghi lịch sử
const GIOI_HAN_LICH_SU = 200               // lấy tối đa 200 lần nhập Excel gần nhất

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().
module.exports = {
  DO_DAI_MAT_KHAU_TOI_THIEU,
  DO_DAI_TEN_DANG_NHAP_TOI_THIEU,
  DO_DAI_TOI_DA_GHI_CHU_KHIEU_NAI,
  DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI,
  DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO,
  DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI,
  DO_DAI_TOI_DA_TIEU_DE_THONG_BAO,
  DUNG_LUONG_FILE_TOI_DA_BYTE,
  GIOI_HAN_LICH_SU,
  MAU_EMAIL,
  MAU_KY_TU_BO_KHI_KIEM_TRA_SDT,
  MAU_NGAY,
  MAU_SO_DIEN_THOAI,
  NGUONG_SAP_HET_HANG,
  SO_DONG_TOI_DA,
  SO_FILE_TOI_DA_MOI_LAN_TAI,
  SO_LOI_NHAP_HIEN_THI,
  SO_LOI_NHAP_LUU_TOI_DA
}
