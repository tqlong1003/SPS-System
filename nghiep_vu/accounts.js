// =======Nghiệp vụ tài khoản: tạo hồ sơ nhân viên cho tài khoản.==========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { CHUC_VU_NHAN_VIEN } = require('../cau_hinh/constants')


async function taoNhanVienChoTaiKhoan(accountId, { name, phone, email, birthDate, address }) {
  //1: Tạo hồ sơ nhân viên
  const employeeResult = await fastify.mongo.db.collection('employees').insertOne({
    employeeCode: `NV-${Date.now().toString().slice(-6)}`,
    name: name || 'Chưa cập nhật',
    birthDate: birthDate || '',
    birthYear: birthDate ? Number(String(birthDate).slice(0, 4)) : null,
    gender: 'Nam',
    phone: phone || '',
    email: email || '',
    position: CHUC_VU_NHAN_VIEN,
    startDate: new Date().toISOString().slice(0, 10),
    address: address || '',
    note: 'Hồ sơ được tạo tự động khi cấp tài khoản đăng nhập - vui lòng bổ sung thêm thông tin.',
    userId: accountId,
    createdAt: new Date()
  })
  //2: Cập nhật tài khoản người dùng
  await fastify.mongo.db.collection('users').updateOne(
    { _id: accountId },
    { $set: { employeeId: employeeResult.insertedId } }
  )

  return employeeResult.insertedId
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().
module.exports = {
  taoNhanVienChoTaiKhoan
}
