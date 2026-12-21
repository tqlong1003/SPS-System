// ======Khách hàng: danh sách, thêm/sửa/xóa, chi tiết, hoạt động, lịch nhắc.========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { LOAI_HOAT_DONG, VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { laAdmin, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { coQuyenTruyCapKhachHang, layIdNhanVienDuocKiemNhiem } = require('../nghiep_vu/access')
const { ghiNhatKyHoatDong } = require('../nghiep_vu/activity')
const { TEN_KHO_CHO_PHAN_CONG } = require('../nghiep_vu/handover')
const { dongBoNhacSinhNhatKhachHang, sinhNhacBaoHanhSapHet } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId, dinhDangNgay, dinhDangNgayGio, laSinhNhatThangNay, soNgayConLai, taoRegexChuaTuKhoa, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')

// Hiển thị danh sách khách hàng
fastify.get('/customers', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  //1 Lấy từ khóa tìm kiếm và bộ lọc
  const searchKeyword = String(req.query.keyword || '').trim() //Lấy từ khóa tìm kiếm trên URL.
  const searchRegex = taoRegexChuaTuKhoa(searchKeyword) //Gọi hàm taoRegexChuaTuKhoa() để tạo biểu thức tìm kiếm.
  const showBirthdayOnly = req.query.filter === 'birthday' //Kiểm tra xem người dùng có chọn lọc khách hàng sinh nhật trong tháng hay không.
  // Chỉ admin: lọc các khách chưa có nhân viên chăm sóc (nhân viên không nhìn thấy khách chưa phân công)
  const showUnassignedOnly = req.query.filter === 'unassigned' && req.user.role === 'admin'

  //2.Xác định khách hàng mà nhân viên được phép xem
  const myId = chuanHoaObjectId(req.user.id) //Lấy ID của tài khoản hiện tại và chuẩn hóa thành ObjectId.
  const coveredIds = req.user.role === 'admin' ? [] : await layIdNhanVienDuocKiemNhiem(fastify.mongo.db, myId) //Gọi hàm layIdNhanVienDuocKiemNhiem() để lấy danh sách ID nhân viên phụ thuộc vào nhân viên hiện tại.
  const filter = req.user.role === 'admin' ? {} : { assignedTo: { $in: [myId, ...coveredIds] } } //Tạo điều kiện tìm kiếm MongoDB.
  if (showUnassignedOnly) filter.assignedTo = null //3.Lọc khách chưa được phân công
  //4.Tìm kiếm khách hàng
  if (searchRegex) {
    filter.$and = [{
      $or: [
        { name: searchRegex },
        { customerCode: searchRegex },
        { phone: searchRegex },
        { email: searchRegex }
      ]
    }]
  }
  //5.Truy vấn danh sách khách hàng
  let customers = await fastify.mongo.db.collection('customers')
    .find(filter)
    .sort({ createdAt: -1 })
    .toArray()
  //6.Lọc khách hàng có sinh nhật trong tháng
  if (showBirthdayOnly) customers = customers.filter(c => laSinhNhatThangNay(c.birthDate))
  //7.Lấy thông tin nhân viên chuyên quản và nhân viên phụ
  const ownerIds = [...new Set(customers.map(c => c.assignedTo).filter(Boolean).map(String))].map(id => new ObjectId(id))
  const owners = ownerIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: ownerIds } }).toArray()
    : []
  //8.Tạo Map để lưu thông tin nhân viên phụ của từng chuyên quản
  const backupOfOwner = new Map(owners.map(o => [o._id.toString(), o.backupStaffId ? o.backupStaffId.toString() : '']))
  const staffIds = [...owners.map(o => o._id), ...owners.map(o => o.backupStaffId).filter(Boolean)]
  const staffList = staffIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: staffIds } }).toArray()
    : []
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))
  // 9.Chuẩn bị dữ liệu cho giao diện
  const customersView = customers.map(c => ({
    ...c,
    assignedToName: c.assignedTo ? (staffNameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? TEN_KHO_CHO_PHAN_CONG : 'Chưa phân công'),
    backupStaffName: (c.assignedTo && backupOfOwner.get(c.assignedTo.toString()))
      ? (staffNameById.get(backupOfOwner.get(c.assignedTo.toString())) || 'Chưa rõ') : '',
    // Chỉ là nhân viên phụ (không phải chuyên quản): xem được, chưa được sửa
    isBackupOnly: req.user.role !== 'admin' && String(c.assignedTo || '') !== String(req.user.id),
    isBirthdayMonth: laSinhNhatThangNay(c.birthDate),
    noStaff: !c.assignedTo // chưa có nhân viên chăm sóc -> huy hiệu đỏ
  }))
  // 10.Trả về view customers.pug với dữ liệu đã xử lý
  return reply.view('customers.pug', {
    customers: customersView, user: req.user, searchKeyword,
    showBirthdayOnly, showUnassignedOnly
  })
})


// [Công dụng] Hiển thị form thêm khách hàng.
fastify.get('/customers/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  // Lấy danh sách nhân viên để hiển thị trong dropdown chọn chuyên quản khi thêm khách hàng mới
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).sort({ name: 1 }).toArray()
  // Trả về view customer_add.pug với dữ liệu người dùng hiện tại và danh sách nhân viên
  return reply.view('customer_add.pug', {
    user: req.user, staffList
  })
})


// [Công dụng] Lưu khách hàng mới và tạo ngay lịch nhắc sinh nhật nếu sinh nhật trong tháng này.
fastify.post('/customers/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body //1. Lấy dữ liệu từ form gửi lên
  const primaryId = assignedTo ? chuanHoaObjectId(assignedTo) : chuanHoaObjectId(req.user.id) //2. Xác định nhân viên chuyên quản
  //3. Lưu khách hàng mới vào cơ sở dữ liệu MongoDB
  const inserted = await fastify.mongo.db.collection('customers').insertOne({
    customerCode: customerCode || `KH-${Date.now().toString().slice(-6)}`,
    name,
    phone: phone || '',
    email: email || '',
    address: address || '',
    birthDate: birthDate || '',
    assignedTo: primaryId,
    note: note || '',
    createdAt: new Date()
  })

  // 4. Tự động tạo lịch nhắc sinh nhật
  await dongBoNhacSinhNhatKhachHang(inserted.insertedId)
  reply.redirect('/customers') //5. Chuyển hướng về danh sách khách hàng sau khi thêm thành công
})


// [Công dụng] Hiển thị form sửa khách (kiểm tra quyền; nhân viên không tự đổi người phụ trách).
fastify.get('/customers/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  // 1. Tìm khách hàng theo id trong cơ sở dữ liệu MongoDB
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng') // 2.truy vấn khách 
  // 3. Kiểm tra quyền truy cập khách hàng: Admin có quyền sửa tất cả; nhân viên chỉ sửa khách được phân công cho mình.
  if (!coQuyenTruyCapKhachHang(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }
  //4. Lấy danh sách nhân viên để phục vụ form.
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).sort({ name: 1 }).toArray()
  // 5. Trả về view customer_edit.pug với dữ liệu khách hàng, danh sách nhân viên và thông tin người dùng hiện tại
  return reply.view('customer_edit.pug', {
    customer, staffList, user: req.user,
    // Khách đã có chuyên quản: chỉ admin đổi trực tiếp, nhân viên phải gửi yêu cầu bàn giao
    lockAssignee: req.user.role !== 'admin' && !!customer.assignedTo
  })
})


// [Công dụng] Lưu sửa khách và cập nhật lại lịch nhắc sinh nhật.
fastify.post('/customers/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body // 1. Lấy dữ liệu từ form gửi lên
  // 2. Tìm khách hàng theo id trong cơ sở dữ liệu MongoDB
  const existing = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!existing) return reply.status(404).send('❌ Không tìm thấy khách hàng') //3.Kiểm tra tồn tại
  //4.Kiểm tra quyền
  if (!coQuyenTruyCapKhachHang(req, existing)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }

  //5. Xác định người phụ trách mới: nếu là nhân viên và khách đã có chuyên quản, giữ nguyên; nếu là admin hoặc khách chưa có chuyên quản, cho phép đổi.
  const lockAssignee = req.user.role !== 'admin' && !!existing.assignedTo
  const newAssignedTo = lockAssignee ? existing.assignedTo : (assignedTo ? chuanHoaObjectId(assignedTo) : null)
  // 6. Cập nhật thông tin khách hàng trong cơ sở dữ liệu MongoDB
  await fastify.mongo.db.collection('customers').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: {
        customerCode, name, phone: phone || '', email: email || '',
        address: address || '', birthDate: birthDate || '',
        assignedTo: newAssignedTo,
        note: note || ''
      }
    }
  )

  // Đồng bộ lại lịch nhắc sinh nhật vì ngày sinh hoặc người phụ trách có thể đã thay đổi.
  await dongBoNhacSinhNhatKhachHang(req.params.id)
  reply.redirect('/customers') //7. Chuyển hướng về danh sách khách hàng sau khi lưu thành công
})


// [Công dụng] Xóa khách (chỉ Admin) cùng toàn bộ dữ liệu liên quan
fastify.get('/customers/delete/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 1.Lấy ID và thông tin khách hàng
  const customerId = new ObjectId(req.params.id)
  const customerDoc = await fastify.mongo.db.collection('customers').findOne({ _id: customerId })
  // 2.Xóa tài khoản đăng nhập của khách hàng
  if (customerDoc && customerDoc.userId) {
    await fastify.mongo.db.collection('users').deleteOne({ _id: customerDoc.userId, role: 'customer' })
  }
  //3.Xóa toàn bộ dữ liệu liên quan
  await fastify.mongo.db.collection('customers').deleteOne({ _id: customerId })
  await fastify.mongo.db.collection('reminders').deleteMany({ customerId })
  await fastify.mongo.db.collection('orders').deleteMany({ customerId })
  await fastify.mongo.db.collection('warranties').deleteMany({ customerId })
  await fastify.mongo.db.collection('activities').deleteMany({ customerId })
  await fastify.mongo.db.collection('complaints').deleteMany({ customerId })
  await fastify.mongo.db.collection('announcement_recipients').deleteMany({ customerId })
  await fastify.mongo.db.collection('handover_logs').deleteMany({ customerId })
  reply.redirect('/customers') //4. Chuyển hướng về danh sách khách hàng sau khi xóa thành công
})


// [Công dụng] Xem chi tiết khách hàng
fastify.get('/customers/detail/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  await sinhNhacBaoHanhSapHet() // làm mới số ngày bảo hành còn lại trong lịch nhắc
  //1.Tìm khách hàng
  const customerId = new ObjectId(req.params.id)
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: customerId })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')

  //2. Kiểm tra quyền xem hồ sơ
  const assignedStaff = customer.assignedTo
    ? await fastify.mongo.db.collection('users').findOne({ _id: customer.assignedTo })
    : null
  //điều kiện xác định người đang xem có phải nhân viên phụ của chuyên quản hay không.
  const isBackupViewer = req.user.role !== 'admin' && !coQuyenTruyCapKhachHang(req, customer) &&
    !!assignedStaff && !!assignedStaff.backupStaffId && assignedStaff.backupStaffId.toString() === String(req.user.id)
  if (!coQuyenTruyCapKhachHang(req, customer) && !isBackupViewer) {
    return reply.status(403).send('❌ Bạn không có quyền xem khách hàng này')
  }
  //3. Lấy dữ liệu liên quan: đơn hàng, hoạt động, bảo hành, nhắc việc, nhân viên phụ, log bàn giao
  const [orders, activities, warranties, reminders, backupStaff, handoverLogs] = await Promise.all([
    fastify.mongo.db.collection('orders').find({ customerId }).sort({ createdAt: -1 }).toArray(),
    fastify.mongo.db.collection('activities').find({ customerId }).sort({ createdAt: -1 }).toArray(),
    fastify.mongo.db.collection('warranties').find({ customerId }).sort({ purchaseDate: -1 }).toArray(),
    fastify.mongo.db.collection('reminders').find({ customerId }).sort({ dueDate: 1 }).toArray(),
    assignedStaff && assignedStaff.backupStaffId ? fastify.mongo.db.collection('users').findOne({ _id: assignedStaff.backupStaffId }) : null,
    fastify.mongo.db.collection('handover_logs').find({ customerId }).sort({ createdAt: -1 }).toArray()
  ])
  //4. Lấy danh sách nhân viên tạo hoạt động để hiển thị tên thay vì ID
  const staffIds = [...new Set(activities.filter(a => a.createdBy).map(a => a.createdBy.toString()))]
  //5.Truy vấn danh sách tài khoản nhân viên tương ứng.
  const staffList = staffIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: staffIds.map(id => new ObjectId(id)) } }).toArray()
    : []
  //6.Tạo Map để chuyển ID nhân viên thành tên hiển thị.
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))
  //7.Chuẩn bị dữ liệu hiển thị
  const activitiesView = activities.map(a => ({
    ...a,
    createdAtText: dinhDangNgay(a.createdAt),
    createdByName: a.createdBy ? (staffNameById.get(a.createdBy.toString()) || 'Nhân viên') : 'Hệ thống'
  }))

  const ordersView = orders.map(o => ({ ...o, createdAtText: dinhDangNgay(o.createdAt) }))

  const warrantiesView = warranties.map(w => ({ ...w, effectiveStatus: trangThaiBaoHanhThucTe(w) }))

  const remindersView = reminders.map(r => ({
    ...r,
    dueDateText: dinhDangNgay(r.dueDate),
    isOverdue: r.status !== 'Đã hoàn thành' && soNgayConLai(r.dueDate) !== null && soNgayConLai(r.dueDate) < 0
  }))
  //8.Render trang chi tiết
  return reply.view('customer_detail.pug', {
    customer, orders: ordersView, activities: activitiesView, warranties: warrantiesView,
    reminders: remindersView,
    assignedStaffName: assignedStaff ? (assignedStaff.name || assignedStaff.username) : (customer.pendingReassign ? TEN_KHO_CHO_PHAN_CONG : 'Chưa phân công'),
    backupStaffName: backupStaff ? (backupStaff.name || backupStaff.username) : 'Chưa chỉ định',
    handoverLogs: handoverLogs.map(l => ({ ...l, createdAtText: dinhDangNgayGio(l.createdAt) })),
    isBackupViewer,
    activityTypes: LOAI_HOAT_DONG,
    user: req.user
  })
})

// [Công dụng] Ghi nhận hoạt động chăm sóc khách hàng ,Chức năng này cho phép nhân viên ghi lại những hoạt động chăm sóc khách hàng như:Gọi điện,Nhắn tin Zalo,Gặp trực tiếp...
fastify.post('/customers/:id/activities', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const customerId = chuanHoaObjectId(req.params.id)  //1.lấy ID khách hàng từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB.
  //2. Tìm khách hàng theo ID trong cơ sở dữ liệu MongoDB
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null 
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')
  //3.Kiểm tra quyền thao tác
  if (!coQuyenTruyCapKhachHang(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }
  //4. Lấy dữ liệu từ form gửi lên
  const { type, note } = req.body
  //5.Kiểm tra và lưu hoạt động
  if (String(note || '').trim()) {
    await ghiNhatKyHoatDong(fastify.mongo.db, {
      customerId,
      type: LOAI_HOAT_DONG.includes(type) ? type : 'Khác',
      note: String(note).trim(),
      userId: req.user.id
    })
  }
  //6. Chuyển hướng về trang chi tiết khách hàng sau khi ghi nhận hoạt động thành công
  reply.redirect(`/customers/detail/${req.params.id}`)
})
