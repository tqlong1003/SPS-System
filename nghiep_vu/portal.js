//======== Dữ liệu cho cổng khách hàng (/my/...).=======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { chuanHoaObjectId, dinhDangNgay, laSinhNhatThangNay, soNgayConLai, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')


// Lấy hồ sơ khách hàng gắn với tài khoản customer đang đăng nhập (cổng khách hàng).
async function layKhachHangCuaToi(req) {
  const userId = chuanHoaObjectId(req.user.id)
  if (!userId) return null
  return fastify.mongo.db.collection('customers').findOne({ userId })
}


// Rút gọn đơn hàng cho khách xem - chỉ trả trường cần thiết, không lộ ghi chú nội bộ/nhân viên phụ trách.
function donHangChoKhachXem(o) {
  return {
    orderCode: o.orderCode,
    status: o.status,
    itemSummary: (o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', '),
    createdAtText: dinhDangNgay(o.createdAt)
  }
}


// Rút gọn phiếu bảo hành cho khách xem, kèm trạng thái thực tế và số ngày còn lại.
function baoHanhChoKhachXem(w) {
  const effectiveStatus = trangThaiBaoHanhThucTe(w)
  return {
    warrantyCode: w.warrantyCode,
    productName: w.productName,
    purchaseDate: w.purchaseDate,
    expiryDate: w.expiryDate,
    warrantyMonths: w.warrantyMonths,
    effectiveStatus,
    daysLeft: effectiveStatus === 'Còn bảo hành' ? soNgayConLai(w.expiryDate) : null
  }
}


// Tổng hợp dữ liệu trang chủ của khách: số đơn, bảo hành còn hạn/sắp hết hạn, đơn gần đây.
async function taoDuLieuCongKhachHang(req) {
  const db = fastify.mongo.db
  const customer = await layKhachHangCuaToi(req)
  if (!customer) return { user: req.user, customer: null, stats: null, recentOrders: [] }

  const [orders, warranties] = await Promise.all([
    db.collection('orders').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray(),
    db.collection('warranties').find({ customerId: customer._id }).toArray()
  ])

  const warrantyViews = warranties.map(baoHanhChoKhachXem)
  const activeWarranties = warrantyViews.filter(w => w.effectiveStatus === 'Còn bảo hành')
  const expiringWarranties = activeWarranties
    .filter(w => w.daysLeft !== null && w.daysLeft >= 0 && w.daysLeft <= 30)
    .sort((a, b) => a.daysLeft - b.daysLeft)

  return {
    user: req.user,
    customer,
    isBirthdayMonth: laSinhNhatThangNay(customer.birthDate),
    stats: {
      orderCount: orders.length,
      openOrderCount: orders.filter(o => o.status === 'open').length,
      activeWarrantyCount: activeWarranties.length,
      expiringWarranties
    },
    recentOrders: orders.slice(0, 5).map(donHangChoKhachXem)
  }
}


// Lấy 1 số thông tin nhân viên đang chăm sóc khách (tên, mã NV, SĐT, email) để hiện ở sidebar của khách.
async function layNhanVienHoTro(userId) {
  try {
    const db = fastify.mongo.db
    const id = chuanHoaObjectId(userId)
    if (!id) return null

    const customer = await db.collection('customers').findOne({ userId: id }, { projection: { assignedTo: 1 } })
    const staffId = customer ? chuanHoaObjectId(customer.assignedTo) : null
    if (!staffId) return null

    const account = await db.collection('users').findOne({ _id: staffId, role: { $in: VAI_TRO_NOI_BO } })
    if (!account) return null
    const employee = await db.collection('employees').findOne({ userId: account._id })

    return {
      name: (employee && employee.name) || account.name || account.username,
      // Admin phụ trách thì không có hồ sơ nhân viên -> không có mã NV
      employeeCode: (employee && employee.employeeCode) || '',
      phone: (employee && employee.phone) || account.phone || '',
      email: (employee && employee.email) || ''
    }
  } catch (err) {
    fastify.log.error(err)
    return null // lỗi truy vấn không được làm hỏng cả trang
  }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  baoHanhChoKhachXem,
  donHangChoKhachXem,
  layKhachHangCuaToi,
  layNhanVienHoTro,
  taoDuLieuCongKhachHang
}
