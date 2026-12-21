//======== Điểm khởi động của CRM Cửa Hàng Điện Thoại.===============
// File này chỉ làm 3 việc: nạp Fastify + plugin (app.js), nạp các hook/route theo chức năng, rồi chạy server.
// Muốn tìm code của một chức năng -> mở file tương ứng trong thư mục routes/ (giao diện + API) hoặc services/ (nghiệp vụ).
//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('./app')

// ================= HOOK DÙNG CHUNG =================
require('./hook_dung_chung/view_context')

// ================= ROUTES (theo chức năng) =================

require('./chuc_nang/auth')            // trang gốc, đăng nhập, đăng xuất
require('./chuc_nang/accounts')        // cấp / quản lý / sửa / xóa tài khoản
require('./chuc_nang/employees')       // hồ sơ nhân sự
require('./chuc_nang/dashboard')       // tổng quan
require('./chuc_nang/customers')       // khách hàng
require('./chuc_nang/reminders')       // nhắc lịch chăm sóc
require('./chuc_nang/products')        // sản phẩm / kho
require('./chuc_nang/product_import')  // nhập sản phẩm từ Excel
require('./chuc_nang/orders')          // đơn hàng
require('./chuc_nang/warranties')      // bảo hành
require('./chuc_nang/portal')          // cổng khách hàng: đơn hàng, bảo hành của tôi
require('./chuc_nang/complaints')      // khiếu nại
require('./chuc_nang/announcements')   // thông báo
require('./chuc_nang/profile')         // thông tin cá nhân, đổi mật khẩu
require('./chuc_nang/handovers')       // bàn giao khách hàng, kho chờ phân công

// ================= CHẠY SERVER =================
// Khởi động server cổng 3000, chạy các migration/index và các tác vụ quét tự động (bảo hành, sinh nhật, vòng đời, nguy cơ rời bỏ) lặp lại mỗi 6 giờ.
const { CHU_KY_QUET_NHAC_TU_DONG_MS } = require('./cau_hinh/constants')
const {
  chuyenDoiChucVuNhanVien,
  chuyenDoiNguoiPhuLenCapNhanVien,
  chuyenDoiTrangThaiLamViec,
  damBaoChiMucBanGiao,
  damBaoChiMucThongBao
} = require('./nghiep_vu/migrations')
const {
  sinhNhacBaoHanhSapHet,
  sinhNhacNguyCoRoiBo,
  sinhNhacSinhNhat,
  sinhNhacVongDoiKhachHang
} = require('./nghiep_vu/reminders')

fastify.listen({ port: 3000, host: '0.0.0.0' }, err => {
  if (err) throw err
  console.log('CRM Cửa Hàng Điện Thoại đang chạy tại http://localhost:3000')
  chuyenDoiChucVuNhanVien()
  chuyenDoiNguoiPhuLenCapNhanVien()
  damBaoChiMucThongBao()
  damBaoChiMucBanGiao()

  // Trạng thái làm việc: đồng bộ dữ liệu cũ (nhân viên đang có khách bị giữ hộ -> tạm vắng)
  chuyenDoiTrangThaiLamViec()

  // Quét bảo hành sắp hết hạn -> tự tạo lịch nhắc (chạy ngay khi khởi động rồi lặp lại định kỳ)
  sinhNhacBaoHanhSapHet()
  setInterval(sinhNhacBaoHanhSapHet, CHU_KY_QUET_NHAC_TU_DONG_MS).unref()

  // Quét khách hàng có sinh nhật tháng này -> tự tạo lịch nhắc chăm sóc sinh nhật (qua tháng mới sẽ tự tạo tiếp)
  sinhNhacSinhNhat()
  setInterval(sinhNhacSinhNhat, CHU_KY_QUET_NHAC_TU_DONG_MS).unref()

  // Quét đơn đã xác nhận -> lịch "Đang dùng" (3/6/12 tháng) và "Tái mua" (từ tháng 18)
  sinhNhacVongDoiKhachHang()
  setInterval(sinhNhacVongDoiKhachHang, CHU_KY_QUET_NHAC_TU_DONG_MS).unref()

  // Quét khách 90 ngày không mua / không liên hệ -> lịch "Nguy cơ rời bỏ"
  sinhNhacNguyCoRoiBo()
  setInterval(sinhNhacNguyCoRoiBo, CHU_KY_QUET_NHAC_TU_DONG_MS).unref()
})
