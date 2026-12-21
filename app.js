//====== Khởi tạo Fastify và đăng ký các plugin. Mọi module khác lấy instance này bằng: const fastify = require('../app')======
//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const path = require('node:path') //Xử lý đường dẫn thư mục, tệp tin.
const { DUNG_LUONG_FILE_TOI_DA_BYTE, SO_FILE_TOI_DA_MOI_LAN_TAI } = require('./cau_hinh/quy_dinh')
const fastify = require('fastify')({ logger: true }) //Khởi tạo máy chủ Backend bằng Fastify.

// ================= PLUGINS =================
// Đọc dữ liệu form HTML (urlencoded) gửi lên và đưa vào req.body.
fastify.register(require('@fastify/formbody'))

// Đọc/ghi cookie - dùng để lưu token đăng nhập (JWT) trên trình duyệt.
fastify.register(require('@fastify/cookie'))

// Nhận file upload (dùng cho nhập sản phẩm từ Excel), giới hạn 5MB / 1 file.
fastify.register(require('@fastify/multipart'), { limits: { fileSize: DUNG_LUONG_FILE_TOI_DA_BYTE, files: SO_FILE_TOI_DA_MOI_LAN_TAI } })

// Ký và kiểm tra token JWT để xác thực người dùng đã đăng nhập.
fastify.register(require('@fastify/jwt'), {
  secret: 'secret123'
})

// Kết nối cơ sở dữ liệu MongoDB (database 'company'), truy cập qua fastify.mongo.db.
fastify.register(require('@fastify/mongodb'), {
  url: 'mongodb://127.0.0.1:27017/company'
})

// Cấu hình render giao diện bằng template Pug (thư mục views).
fastify.register(require('@fastify/view'), {
  engine: { pug: require('pug') },
  root: path.join(__dirname, 'views')
})

// Phục vụ file tĩnh (CSS, JS, ảnh) trong thư mục public qua đường dẫn /public/.
fastify.register(require('@fastify/static'), {
  root: path.join(__dirname, 'public'),
  prefix: '/public/'
})

module.exports = fastify
