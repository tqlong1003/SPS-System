// ==========Quản lý nhân viên (hồ sơ nhân sự).=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { CHUC_VU_NHAN_VIEN, DANH_SACH_GIOI_TINH, VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { laAdmin, xacThuc } = require('../trung_gian/auth')
const { banGiaoKhiXoaTaiKhoan } = require('../nghiep_vu/handover')
const { chuanHoaObjectId, dinhDangNgay, dinhDangNgaySinh, dinhDangThamNien, layGiaTriTruong, ngaySinhHopLe, taoRegexChuaTuKhoa, tinhTuoiTuNgaySinh } = require('../tien_ich/helpers')


fastify.get('/employees', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  //1. lấy từ khóa tìm kiếm 
  const searchKeyword = String(req.query.keyword || '').trim().slice(0, 100) 
  // 2.tạo biểu thức tìm kiếm ,Hàm taoRegexChuaTuKhoa() tạo biểu thức chính quy (Regex) để tìm kiếm dữ liệu.
  const searchRegex = taoRegexChuaTuKhoa(searchKeyword) 
  // 3. tạo bộ lọc tìm kiếm dựa trên từ khóa
  const filter = {}  
  // 4. nếu có từ khóa tìm kiếm, thêm điều kiện tìm kiếm vào bộ lọc
  if (searchRegex) {  
    filter.$or = [
      { employeeCode: searchRegex },
      { name: searchRegex },
      { phone: searchRegex },
      { email: searchRegex },
      { address: searchRegex },
      { gender: searchRegex },
      { position: searchRegex }
    ]
  }
  // 5. truy vấn cơ sở dữ liệu để lấy danh sách nhân viên và tổng số lượng nhân viên
  const employeesCol = fastify.mongo.db.collection('employees')
  // 6. sử dụng Promise.all để thực hiện hai truy vấn song song: lấy danh sách nhân viên và đếm tổng số lượng nhân viên
  const [employees, totalCount] = await Promise.all([
    employeesCol.find(filter).sort({ createdAt: -1 }).toArray(), //tìm nhân viên theo điều kiện
    employeesCol.countDocuments({}) // đếm tổng toàn bộ nhân viên, không phụ thuộc từ khóa
  ])
  
  // 7. tạo danh sách nhân viên hiển thị trên giao diện, thêm thông tin ngày sinh và năm sinh
  const employeesView = employees.map(e => ({
    ...e,  //...e có nghĩa là sao chép toàn bộ dữ liệu nhân viên ban đầu.
    // Nếu có ngày sinh đầy đủ thì hiển thị dd/mm/yyyy + tuổi chính xác; nếu chỉ có năm sinh thì hiển thị năm sinh.
    birthText: e.birthDate ? dinhDangNgaySinh(e.birthDate) : (e.birthYear ? String(e.birthYear) : '')
  }))

  // 8. trả về giao diện danh sách nhân viên
  return reply.view('employees.pug', {
    employees: employeesView,
    user: req.user,
    totalCount,
    searchKeyword,
    resultCount: employeesView.length
  })
})


fastify.get('/employees/detail/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const employeeId = chuanHoaObjectId(req.params.id)  // 1. Chuyển đổi id từ chuỗi sang ObjectId để truy vấn MongoDB
  //2. Tìm nhân viên theo id trong cơ sở dữ liệu MongoDB
  const employee = employeeId 
    ? await fastify.mongo.db.collection('employees').findOne({ _id: employeeId })
    : null
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. Lấy thông tin tài khoản liên kết với nhân viên (nếu có)
  const accountId = chuanHoaObjectId(employee.userId)
  // 4. Lấy thông tin tài khoản từ cơ sở dữ liệu MongoDB theo id của tài khoản liên kết với nhân viên
  const usersCol = fastify.mongo.db.collection('users')
  const accountById = accountId ? await usersCol.findOne({ _id: accountId }) : null
  const account = accountById || await usersCol.findOne({ employeeId: employee._id }) // 5. Nếu không tìm thấy tài khoản liên kết, tìm kiếm tài khoản theo employeeId
  // 6. Định dạng ngày bắt đầu làm việc và tính thâm niên của nhân viên
  const startDateText = employee.startDate ? dinhDangNgay(employee.startDate) : '' //dinhDangNgay(): Định dạng ngày bắt đầu làm việc.
  const seniority = dinhDangThamNien(employee.startDate) //dinhDangThamNien(): Tính thâm niên của nhân viên dựa trên ngày bắt đầu làm việc.
  //7.Tạo object thông tin hiển thị
  const info = {
    birthYearText: employee.birthDate && tinhTuoiTuNgaySinh(employee.birthDate) !== null
      ? `${dinhDangNgaySinh(employee.birthDate)} (${tinhTuoiTuNgaySinh(employee.birthDate)} tuổi)`
      : (employee.birthYear ? `${employee.birthYear} (${new Date().getFullYear() - Number(employee.birthYear)} tuổi)` : ''),
    startDateText: startDateText && seniority ? `${startDateText} (thâm niên ${seniority})` : startDateText,
    createdAtText: employee.createdAt ? new Date(employee.createdAt).toLocaleString('vi-VN') : '',
    accountRoleText: account ? (account.role === 'admin' ? 'Quản trị viên' : 'Nhân viên') : '',
    accountCreatedAtText: account && account.createdAt ? new Date(account.createdAt).toLocaleString('vi-VN') : ''
  }
  // 8.Hiển thị trang chi tiết
  return reply.view('employee_detail.pug', { employee, account, info, user: req.user })
})


// 1. chức năng lấy thông tin nhân viên và hiển thị lên form chỉnh sửa.
fastify.get('/employees/edit/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 2. Tìm nhân viên theo id trong cơ sở dữ liệu MongoDB
  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. hiển thị form sửa 
  return reply.view('employee_edit.pug', {
    employee,
    user: req.user,
    genders: DANH_SACH_GIOI_TINH
  })
})


// [Công dụng] xử lý và Lưu sửa hồ sơ nhân viên sau khi sửa.
fastify.post('/employees/edit/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const name = layGiaTriTruong(body.name)
  const birthDate = String(layGiaTriTruong(body.birthDate) || '').trim()
  const gender = layGiaTriTruong(body.gender)
  const phone = layGiaTriTruong(body.phone)
  const email = layGiaTriTruong(body.email)
  const startDate = layGiaTriTruong(body.startDate)
  const address = layGiaTriTruong(body.address)
  const note = layGiaTriTruong(body.note)
  // 2. Tìm nhân viên cần chỉnh sửa theo id trong cơ sở dữ liệu MongoDB
  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. Kiểm tra ngày sinh hợp lệ (không được ở tương lai)
  if (birthDate && !ngaySinhHopLe(birthDate)) return reply.status(400).send('❌ Ngày sinh không hợp lệ (không được ở tương lai)')
  // 4. Cập nhật dữ liệu vào MongoDB
  await fastify.mongo.db.collection('employees').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: {
        name,
        // Có ngày sinh thì suy ra năm sinh; để trống thì giữ nguyên năm sinh cũ (hồ sơ cũ chỉ có năm)
        birthDate,
        birthYear: birthDate ? Number(birthDate.slice(0, 4)) : (employee.birthYear || null),
        gender: gender || 'Nam',
        phone: phone || '',
        email: email || '',
        // Chức vụ cố định là "Nhân viên", không nhận giá trị từ form
        position: CHUC_VU_NHAN_VIEN,
        startDate: startDate || '',
        address: address || '',
        note: note || ''
      }
    }
  )
  // 5. Sau khi lưu xong, chuyển hướng về trang danh sách nhân viên
  reply.redirect('/employees')
})


fastify.get('/employees/delete/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const employeeId = chuanHoaObjectId(req.params.id)
  const employee = employeeId ? await db.collection('employees').findOne({ _id: employeeId }) : null
  if (!employee) return reply.redirect('/employees')

  // Tìm tài khoản nội bộ liên kết (theo userId trên hồ sơ hoặc employeeId trên tài khoản)
  const links = [{ employeeId: employee._id }]
  const userId = chuanHoaObjectId(employee.userId)
  if (userId) links.push({ _id: userId })
  const accounts = await db.collection('users').find({ $or: links, role: { $in: VAI_TRO_NOI_BO } }).toArray()

  if (accounts.some(a => String(a._id) === String(req.user.id))) {
    return reply.status(400).send('❌ Không thể xóa nhân viên đang gắn với tài khoản bạn đang đăng nhập')
  }

  for (const account of accounts) {
    await db.collection('users').deleteOne({ _id: account._id })
    // Chuyển khách và công việc dang dở cho người khác (giống khi xóa tài khoản)
    await banGiaoKhiXoaTaiKhoan(db, account, req.user)
  }
  await db.collection('employees').deleteOne({ _id: employee._id })
  reply.redirect('/employees')
})
