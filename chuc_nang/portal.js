//======== Cổng khách hàng: đơn hàng và bảo hành của tôi.=======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { chiKhachHang, xacThuc } = require('../trung_gian/auth')
const { baoHanhChoKhachXem, donHangChoKhachXem, layKhachHangCuaToi } = require('../nghiep_vu/portal')


// Khách hàng chỉ XEM đơn hàng / bảo hành của CHÍNH MÌNH (lọc theo hồ sơ khách hàng gắn với tài khoản).
// Mọi truy vấn đều lấy customerId từ DB theo tài khoản đang đăng nhập, KHÔNG nhận từ URL/form
// => khách này không thể xem dữ liệu của khách khác.

// [Công dụng] Cổng khách: khách xem đơn của CHÍNH MÌNH (customerId lấy từ DB theo tài khoản, không nhận từ URL).
fastify.get('/my/orders', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const customer = await layKhachHangCuaToi(req)
  const orders = customer
    ? await fastify.mongo.db.collection('orders').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray()
    : []

  return reply.view('my_orders.pug', {
    user: req.user,
    customer,
    orders: orders.map(donHangChoKhachXem)
  })
})


// [Công dụng] Cổng khách: khách xem phiếu bảo hành của chính mình.
fastify.get('/my/warranties', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const customer = await layKhachHangCuaToi(req)
  const warranties = customer
    ? await fastify.mongo.db.collection('warranties').find({ customerId: customer._id }).sort({ purchaseDate: -1 }).toArray()
    : []

  return reply.view('my_warranties.pug', {
    user: req.user,
    customer,
    warranties: warranties.map(baoHanhChoKhachXem)
  })
})
