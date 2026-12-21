//====== Trang tổng quan (dashboard).========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { NGUONG_SAP_HET_HANG } = require('../cau_hinh/quy_dinh')
const { xacThuc } = require('../trung_gian/auth')
const { boLocPhamVi } = require('../nghiep_vu/access')
const { taoDuLieuCongKhachHang } = require('../nghiep_vu/portal')
const { chuanHoaObjectId, soNgayConLai, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')


// [Công dụng] Trang tổng quan: khách có trang chủ riêng; nhân viên/admin thấy số khách, đơn đang xử lý, bảo hành sắp hết hạn, hàng sắp hết, số nhân viên.
fastify.get('/dashboard', { preHandler: [xacThuc] }, async (req, reply) => {
  //1. Phân quyền khách hàng
  if (req.user.role === 'customer') {
    return reply.view('portal_home.pug', await taoDuLieuCongKhachHang(req))  //taoDuLieuCongKhachHang(req): Hàm lấy dữ liệu dành riêng cho khách hàng.
  }
  //2.Xác định phạm vi dữ liệu Admin có thể xem dữ liệu khách hàng và đơn hàng trên phạm vi toàn hệ thống.Nhân viên chỉ xem dữ liệu được phân công cho mình.
  const ownerScope = boLocPhamVi(req, 'assignedTo')
  const db = fastify.mongo.db // 3.Kết nối cơ sở dữ liệu MongoDB
  // 4. Sử dụng Promise.all để thực hiện nhiều truy vấn song song và lấy dữ liệu thống kê cho dashboard
  const [customerCount, openOrderCount, warranties, productCount, lowStockProducts, employeeCount] = await Promise.all([
    db.collection('customers').countDocuments(ownerScope),  //Đếm số lượng khách hàng
    db.collection('orders').countDocuments({ ...ownerScope, status: 'open' }), //Đếm đơn hàng đang xử lý
    db.collection('warranties').find(req.user.role === 'admin' ? {} : { assignedTo: chuanHoaObjectId(req.user.id) }).toArray(), //Lấy danh sách bảo hành
    db.collection('products').countDocuments({}), //Đếm tổng số sản phẩm
    db.collection('products').find({ stockQty: { $lte: NGUONG_SAP_HET_HANG } }).sort({ stockQty: 1 }).limit(5).toArray(), //Lấy 5 sản phẩm sắp hết hàng
    db.collection('employees').countDocuments({}) //Đếm tổng số nhân viên
  ])
  //5.Lọc danh sách bảo hành sắp hết hạn
  const expiringWarranties = warranties
    .filter(w => trangThaiBaoHanhThucTe(w) === 'Còn bảo hành')
    .map(w => {
      const days = soNgayConLai(w.expiryDate)
      if (days === null || days < 0 || days > 30) return null
      return { ...w, daysUntilExpiration: days }
    })
    .filter(Boolean)
    .sort((a, b) => a.daysUntilExpiration - b.daysUntilExpiration)
  // 6. Tổng hợp dữ liệu Dashboard
  const dashboardStats = {
    customerCount,
    openOrderCount,
    warrantyCount: warranties.length,
    expiringWarranties,
    productCount,
    lowStockProducts,
    employeeCount
  }
  // 7. Trả về view dashboard.pug với dữ liệu thống kê
  return reply.view('dashboard.pug', { user: req.user, dashboardStats })
})
