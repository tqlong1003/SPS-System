// ========Trang gốc, đăng nhập, đăng xuất.=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const bcrypt = require('bcrypt')
const fastify = require('../app')


// Trang gốc: chuyển hướng sang trang đăng nhập.
fastify.get('/', async (req, reply) => {
  reply.redirect('/login')
})


// 1.Hiển thị form đăng nhập.
fastify.get('/login', async (req, reply) => {
  // 2: Nếu đã đăng nhập thì chuyển thẳng vào /dashboard, không cần hiện form đăng nhập nữa.
  return reply.view('login.pug')
})


// Xử lý đăng nhập: so khớp mật khẩu (bcrypt, tự nâng cấp mật khẩu thường lên mã hóa), ký JWT, đặt cookie 24 giờ rồi vào /dashboard.
fastify.post('/login', async (req, reply) => {
  const { username, password } = req.body //1. Lấy thông tin tài khoản
  const user = await fastify.mongo.db.collection('users').findOne({ username }) // 2: Tìm tài khoản trong cơ sở dữ liệu MongoDB theo username

  //3 :Kiểm tra tài khoản có tồn tại không
  if (!user) {
    return reply.view('login.pug', { error: 'Tài khoản không tồn tại' })
  }

  // 4:Kiểm tra mật khẩu đã mã hóa hay chưa
  const storedPassword = user.password || ''
  const isHashedPassword = typeof storedPassword === 'string' && storedPassword.startsWith('$2')
  const match = isHashedPassword //So sánh mật khẩu
    ? await bcrypt.compare(password, storedPassword)
    : password === storedPassword
  // 5: Nếu mật khẩu không khớp, trả về trang đăng nhập với thông báo lỗi
  if (!match) {
    return reply.view('login.pug', { error: 'Mật khẩu không chính xác' })
  }
  // 6: Nếu mật khẩu đang lưu chưa được mã hóa, hệ thống sẽ sử dụng bcrypt để mã hóa.
  if (!isHashedPassword) {
    const hashedPassword = await bcrypt.hash(password, 10)
    await fastify.mongo.db.collection('users').updateOne(
      { _id: user._id },
      { $set: { password: hashedPassword } }
    )
  }
  //7 Tạo JWT và lưu Cookie
  const token = fastify.jwt.sign({
    id: user._id,
    username: user.username,
    role: user.role,
    name: user.name || user.username
  })
  // 8. Đặt cookie 'token' với giá trị JWT và các tùy chọn bảo mật, sau đó chuyển hướng người dùng đến trang /dashboard.
  reply.setCookie('token', token, {
    path: '/',
    httpOnly: true,
    maxAge: 3600 * 24
  }).redirect('/dashboard')
})


// [Công dụng] Đăng xuất: xóa cookie token và về trang đăng nhập.
fastify.get('/logout', async (req, reply) => {
  reply.clearCookie('token').redirect('/login')
})
