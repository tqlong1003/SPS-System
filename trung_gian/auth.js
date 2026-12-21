//====== Middleware xác thực và phân quyền (đăng nhập, admin, nhân viên, khách hàng).==============

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')


//  Middleware xác thực: đọc token từ cookie, hợp lệ thì gán req.user, sai/hết hạn thì chuyển về /login.
async function xacThuc(req, reply) {
  try {
    const token = req.cookies.token
    req.user = fastify.jwt.verify(token)
  } catch (err) {
    return reply.redirect('/login')
  }
}


//  Middleware chỉ cho Admin đi tiếp, người khác nhận lỗi 403.
function laAdmin(req, reply, done) {
  if (req.user.role !== 'admin') {
    return reply.status(403).send('❌ Bạn không có quyền thực hiện hành động này')
  }
  done()
}



// Middleware chặn tài khoản KHÁCH HÀNG khỏi các chức năng nội bộ (khách, đơn, bảo hành...).
function chiNhanVien(req, reply, done) {
  if (req.user.role === 'customer') {
    return reply.status(403).send('❌ Tài khoản khách hàng không có quyền truy cập chức năng này')
  }
  done()
}


// Chỉ tài khoản KHÁCH HÀNG mới vào được cổng khách hàng (/my/...)
// Middleware chỉ cho tài khoản KHÁCH HÀNG vào cổng khách hàng (/my/...).
function chiKhachHang(req, reply, done) {
  if (req.user.role !== 'customer') {
    return reply.status(403).send('❌ Chức năng này dành cho tài khoản khách hàng')
  }
  done()
}


//  Tổ hợp middleware dùng nhiều nhất: đã đăng nhập + không phải khách hàng (dùng: { preHandler: yeuCauNhanVien }).
const yeuCauNhanVien = [xacThuc, chiNhanVien]

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  chiKhachHang,
  laAdmin,
  xacThuc,
  yeuCauNhanVien
}
