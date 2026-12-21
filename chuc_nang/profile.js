//========= Thông tin tài khoản và đổi mật khẩu.=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const bcrypt = require('bcrypt')
const fastify = require('../app')
const { chiKhachHang, xacThuc } = require('../trung_gian/auth')
const { layKhachHangCuaToi } = require('../nghiep_vu/portal')
const { dongBoNhacSinhNhatKhachHang } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId } = require('../tien_ich/helpers')


// [Công dụng] Trang thông tin tài khoản: khách thấy hồ sơ + số đơn/bảo hành; nhân viên thấy số khách và đơn mình phụ trách.
fastify.get('/profile', { preHandler: [xacThuc] }, async (req, reply) => {
  const account = await fastify.mongo.db.collection('users').findOne({ _id: new ObjectId(req.user.id) })

  // Khách hàng: hiển thị hồ sơ khách hàng + số đơn / số phiếu bảo hành của mình
  if (req.user.role === 'customer') {
    const customer = await layKhachHangCuaToi(req)
    const [myOrderCount, myWarrantyCount] = customer
      ? await Promise.all([
          fastify.mongo.db.collection('orders').countDocuments({ customerId: customer._id }),
          fastify.mongo.db.collection('warranties').countDocuments({ customerId: customer._id })
        ])
      : [0, 0]
    return reply.view('profile.pug', { user: req.user, account, customer, myOrderCount, myWarrantyCount })
  }

  const myCustomerCount = await fastify.mongo.db.collection('customers').countDocuments({ assignedTo: new ObjectId(req.user.id) })
  const myOrderCount = await fastify.mongo.db.collection('orders').countDocuments({ assignedTo: new ObjectId(req.user.id), status: 'open' })
  return reply.view('profile.pug', { user: req.user, account, myCustomerCount, myOrderCount })
})


// Khách hàng tự cập nhật thông tin liên hệ của mình
// [Công dụng] Form khách tự cập nhật thông tin liên hệ.
fastify.get('/profile/edit', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const customer = await layKhachHangCuaToi(req)
  if (!customer) {
    return reply.status(404).send('❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.')
  }
  return reply.view('profile_edit.pug', { user: req.user, customer, error: null })
})


// [Công dụng] Lưu thông tin liên hệ của khách (không sửa mã KH, người phụ trách, ghi chú nội bộ), đồng bộ lịch sinh nhật và cấp lại token để tên hiển thị cập nhật ngay.
fastify.post('/profile/edit', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const customer = await layKhachHangCuaToi(req)
  if (!customer) {
    return reply.status(404).send('❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.')
  }

  const body = req.body || {}
  const name = String(body.name || '').trim()
  const phone = String(body.phone || '').trim()
  const email = String(body.email || '').trim()
  const address = String(body.address || '').trim()
  const birthDate = String(body.birthDate || '').trim()

  if (!name) {
    return reply.view('profile_edit.pug', {
      user: req.user,
      customer: { ...customer, name, phone, email, address, birthDate },
      error: 'Họ và tên không được để trống!'
    })
  }

  // Khách hàng chỉ sửa được thông tin liên hệ; mã KH, người phụ trách, ghi chú nội bộ do cửa hàng quản lý
  await fastify.mongo.db.collection('customers').updateOne(
    { _id: customer._id },
    { $set: { name, phone, email, address, birthDate } }
  )
  await dongBoNhacSinhNhatKhachHang(customer._id)
  await fastify.mongo.db.collection('users').updateOne(
    { _id: chuanHoaObjectId(req.user.id) },
    { $set: { name, phone } }
  )

  // Cấp lại token để tên hiển thị trên thanh trên cùng cập nhật ngay
  const token = fastify.jwt.sign({
    id: req.user.id,
    username: req.user.username,
    role: req.user.role,
    name
  })

  reply.setCookie('token', token, {
    path: '/',
    httpOnly: true,
    maxAge: 3600 * 24
  }).redirect('/profile')
})


// [Công dụng] Hiển thị form đổi mật khẩu.
fastify.get('/change-password', { preHandler: [xacThuc] }, async (req, reply) => {
  return reply.view('change_password.pug', { user: req.user, error: null, success: null })
})


// [Công dụng] Đổi mật khẩu: kiểm tra mật khẩu cũ, mã hóa mật khẩu mới bằng bcrypt rồi đăng xuất để đăng nhập lại.
fastify.post('/change-password', { preHandler: [xacThuc] }, async (req, reply) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body

    if (!currentPassword || !newPassword || !confirmPassword) {
      return reply.view('change_password.pug', { user: req.user, error: 'Vui lòng nhập đầy đủ thông tin!', success: null })
    }
    if (newPassword !== confirmPassword) {
      return reply.view('change_password.pug', { user: req.user, error: 'Mật khẩu xác nhận không khớp!', success: null })
    }

    const user = await fastify.mongo.db.collection('users').findOne({ _id: new ObjectId(req.user.id) })
    if (!user) {
      return reply.view('change_password.pug', { user: req.user, error: 'Không tìm thấy tài khoản!', success: null })
    }

    const match = await bcrypt.compare(currentPassword, user.password)
    if (!match) {
      return reply.view('change_password.pug', { user: req.user, error: 'Mật khẩu hiện tại không đúng!', success: null })
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10)
    await fastify.mongo.db.collection('users').updateOne({ _id: user._id }, { $set: { password: hashedPassword } })

    return reply.clearCookie('token').redirect('/login')
  } catch (err) {
    fastify.log.error(err)
    return reply.view('change_password.pug', { user: req.user, error: '❌ Đã xảy ra lỗi hệ thống!', success: null })
  }
})
