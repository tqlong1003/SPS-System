// ======Ghi nhật ký hoạt động chăm sóc khách hàng.===========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { chuanHoaObjectId } = require('../tien_ich/helpers')


// công dụng: Ghi lịch sử chăm sóc khách hàng  - Mỗi sự kiện quan trọng (tạo đơn, xác nhận đơn, hoàn thành lịch nhắc, tạo bảo hành...) đều gọi hàm này để lại dấu vết trên hồ sơ khách.
// Nhận kết nối database và một object gồm: khách nào, loại sự kiện, nội dung, đơn liên quan (nếu có), người thực hiện.
async function ghiNhatKyHoatDong(db, { customerId, type, note, orderId, userId }) {
  if (!customerId) return
  await db.collection('activities').insertOne({
    customerId: chuanHoaObjectId(customerId),
    orderId: orderId ? chuanHoaObjectId(orderId) : null,
    type,
    note: note || '',
    createdBy: userId ? chuanHoaObjectId(userId) : null,
    createdAt: new Date()
  })
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  ghiNhatKyHoatDong
}
