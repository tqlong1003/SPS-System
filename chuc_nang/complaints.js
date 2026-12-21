// =====Khiếu nại: phía khách hàng (/my/complaints) và phía nhân viên (/complaints).=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { chiKhachHang, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { DO_DAI_TOI_DA_GHI_CHU_KHIEU_NAI, DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI, DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI } = require('../cau_hinh/quy_dinh')
const { ghiNhatKyHoatDong } = require('../nghiep_vu/activity')
const { DANH_SACH_TRANG_THAI_KHIEU_NAI, HANH_DONG_KHIEU_NAI, PHAN_LOAI_KHIEU_NAI, THONG_BAO_CHUA_LIEN_KET_KHACH_HANG, TRANG_THAI_KHIEU_NAI, boLocKhieuNaiTheoNhanVien, khieuNaiKemMaDon, layLuaChonDonHangKhieuNai, layPhanHoiNgoaiGio, nhanVienCoQuyenXemKhieuNai, phanTichFormKhieuNai, timKhieuNaiCuaToi } = require('../nghiep_vu/complaints')
const { layKhachHangCuaToi } = require('../nghiep_vu/portal')
const { chuanHoaObjectId } = require('../tien_ich/helpers')


// [Công dụng] Danh sách khiếu nại của khách.
fastify.get('/my/complaints', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await layKhachHangCuaToi(req)
  const complaints = customer
    ? await db.collection('complaints').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray()
    : []
  return reply.view('complaints.pug', {
    user: req.user,
    customer,
    complaints: await khieuNaiKemMaDon(db, complaints),
    NEW_STATUS: TRANG_THAI_KHIEU_NAI.MOI_GUI
  })
})


// [Công dụng] Hiển thị form gửi khiếu nại.
fastify.get('/my/complaints/add', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const customer = await layKhachHangCuaToi(req)
  if (!customer) return reply.status(404).send(THONG_BAO_CHUA_LIEN_KET_KHACH_HANG)
  return reply.view('complaint_form.pug', {
    user: req.user, isEdit: false, complaint: null, error: null, form: {},
    categories: PHAN_LOAI_KHIEU_NAI,
    orders: await layLuaChonDonHangKhieuNai(fastify.mongo.db, customer),
    titleMax: DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI, contentMax: DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI
  })
})


// [Công dụng] Khách gửi khiếu nại; ngoài giờ làm việc hệ thống tự phản hồi, giao cho nhân viên phụ trách và ghi lịch sử.
fastify.post('/my/complaints/add', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await layKhachHangCuaToi(req)
  if (!customer) return reply.status(404).send(THONG_BAO_CHUA_LIEN_KET_KHACH_HANG)

  const parsed = await phanTichFormKhieuNai(db, customer, req.body || {})
  if (parsed.error) {
    return reply.view('complaint_form.pug', {
      user: req.user, isEdit: false, complaint: null, error: parsed.error, form: parsed.form,
      categories: PHAN_LOAI_KHIEU_NAI,
      orders: await layLuaChonDonHangKhieuNai(db, customer),
      titleMax: DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI, contentMax: DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI
    })
  }

  const now = new Date()
  const complaintCode = `KN-${Date.now().toString().slice(-6)}`
  // Gửi ngoài giờ làm việc (8h-18h): hệ thống tự động báo cho khách ngay sau khi gửi
  const autoReply = layPhanHoiNgoaiGio(now)
  const history = [{ status: TRANG_THAI_KHIEU_NAI.MOI_GUI, note: 'Khách hàng gửi khiếu nại', byName: customer.name, byRole: 'customer', at: now }]
  if (autoReply) {
    history.push({ status: TRANG_THAI_KHIEU_NAI.MOI_GUI, note: autoReply, byName: 'Hệ thống', byRole: 'system', at: now })
  }
  const result = await db.collection('complaints').insertOne({
    complaintCode,
    customerId: customer._id,
    ...parsed.data,
    status: TRANG_THAI_KHIEU_NAI.MOI_GUI,
    // Giao cho nhân viên đang phụ trách khách; chưa có thì để trống cho nhân viên nào nhận cũng được
    assignedTo: customer.assignedTo || null,
    afterHours: !!autoReply,
    history,
    createdAt: now,
    updatedAt: now
  })

  await ghiNhatKyHoatDong(db, {
    customerId: customer._id,
    orderId: parsed.data.orderId,
    type: 'Khiếu nại',
    note: `Khách hàng gửi khiếu nại ${complaintCode}: ${parsed.data.title}`,
    userId: req.user.id
  })
  reply.redirect(`/my/complaints/${result.insertedId}${autoReply ? '?notice=afterhours' : ''}`)
})


// [Công dụng] Hiển thị form sửa khiếu nại (chỉ khi còn 'Mới gửi').
fastify.get('/my/complaints/edit/:id', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const { customer, complaint } = await timKhieuNaiCuaToi(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (complaint.status !== TRANG_THAI_KHIEU_NAI.MOI_GUI) {
    return reply.status(403).send('❌ Nhân viên đã xác nhận khiếu nại này nên không thể sửa nữa')
  }
  return reply.view('complaint_form.pug', {
    user: req.user, isEdit: true, complaint, error: null,
    form: {
      category: complaint.category, orderId: complaint.orderId ? String(complaint.orderId) : '',
      title: complaint.title, content: complaint.content
    },
    categories: PHAN_LOAI_KHIEU_NAI,
    orders: await layLuaChonDonHangKhieuNai(fastify.mongo.db, customer),
    titleMax: DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI, contentMax: DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI
  })
})


// [Công dụng] Lưu sửa khiếu nại; điều kiện trạng thái nằm trong câu lệnh update để chống lệch khi nhân viên vừa xác nhận.
fastify.post('/my/complaints/edit/:id', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const { customer, complaint } = await timKhieuNaiCuaToi(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')

  const parsed = await phanTichFormKhieuNai(db, customer, req.body || {})
  if (parsed.error) {
    return reply.view('complaint_form.pug', {
      user: req.user, isEdit: true, complaint, error: parsed.error, form: parsed.form,
      categories: PHAN_LOAI_KHIEU_NAI,
      orders: await layLuaChonDonHangKhieuNai(db, customer),
      titleMax: DO_DAI_TOI_DA_TIEU_DE_KHIEU_NAI, contentMax: DO_DAI_TOI_DA_NOI_DUNG_KHIEU_NAI
    })
  }

  // Điều kiện status = "Mới gửi" nằm trong chính câu lệnh update (chống lệch khi NV vừa xác nhận)
  const now = new Date()
  const result = await db.collection('complaints').updateOne(
    { _id: complaint._id, customerId: customer._id, status: TRANG_THAI_KHIEU_NAI.MOI_GUI },
    {
      $set: { ...parsed.data, updatedAt: now },
      $push: { history: { status: TRANG_THAI_KHIEU_NAI.MOI_GUI, note: 'Khách hàng chỉnh sửa nội dung khiếu nại', byName: customer.name, byRole: 'customer', at: now } }
    }
  )
  if (result.matchedCount === 0) {
    return reply.status(409).send('❌ Nhân viên vừa xác nhận khiếu nại này nên không thể sửa nữa')
  }

  await ghiNhatKyHoatDong(db, {
    customerId: customer._id, orderId: parsed.data.orderId, type: 'Khiếu nại',
    note: `Khách hàng sửa khiếu nại ${complaint.complaintCode}`, userId: req.user.id
  })
  reply.redirect(`/my/complaints/${complaint._id}`)
})


// [Công dụng] Khách xóa khiếu nại (chỉ khi nhân viên chưa xác nhận).
fastify.post('/my/complaints/delete/:id', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const { customer, complaint } = await timKhieuNaiCuaToi(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')

  const result = await db.collection('complaints').deleteOne({
    _id: complaint._id, customerId: customer._id, status: TRANG_THAI_KHIEU_NAI.MOI_GUI
  })
  if (result.deletedCount === 0) {
    return reply.status(409).send('❌ Nhân viên đã xác nhận khiếu nại này nên không thể xóa')
  }

  await ghiNhatKyHoatDong(db, {
    customerId: customer._id, orderId: complaint.orderId, type: 'Khiếu nại',
    note: `Khách hàng đã xóa khiếu nại ${complaint.complaintCode} (${complaint.title})`, userId: req.user.id
  })
  reply.redirect('/my/complaints')
})


// [Công dụng] Chi tiết khiếu nại phía khách, kèm thông báo tự động nếu gửi ngoài giờ.
fastify.get('/my/complaints/:id', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const { customer, complaint } = await timKhieuNaiCuaToi(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  const [view] = await khieuNaiKemMaDon(fastify.mongo.db, [complaint])
  // Vừa gửi ngoài giờ làm việc: hiện thông báo tự động ngay đầu trang
  const afterHoursNotice = req.query.notice === 'afterhours' && complaint.afterHours
    ? ((complaint.history || []).find(h => h.byRole === 'system') || {}).note || ''
    : ''
  return reply.view('complaint_detail.pug', {
    user: req.user, customer, complaint: view, canModify: complaint.status === TRANG_THAI_KHIEU_NAI.MOI_GUI, afterHoursNotice
  })
})


// ---------- PHÍA NHÂN VIÊN PHỤ TRÁCH / ADMIN ----------
// [Công dụng] Danh sách khiếu nại phía nhân viên/admin, lọc theo trạng thái kèm số đếm.
fastify.get('/complaints', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const scope = boLocKhieuNaiTheoNhanVien(req)
  const statusFilter = DANH_SACH_TRANG_THAI_KHIEU_NAI.includes(req.query.status) ? req.query.status : ''
  const filter = { ...scope }
  if (statusFilter) filter.status = statusFilter

  const [complaints, countRows] = await Promise.all([
    db.collection('complaints').find(filter).sort({ createdAt: -1 }).toArray(),
    db.collection('complaints').aggregate([
      { $match: scope },
      { $group: { _id: '$status', n: { $sum: 1 } } }
    ]).toArray()
  ])
  const counts = Object.fromEntries(countRows.map(r => [r._id, r.n]))

  const customerIds = complaints.map(c => c.customerId).filter(Boolean)
  const customers = customerIds.length
    ? await db.collection('customers').find({ _id: { $in: customerIds } }).toArray()
    : []
  const customerNameById = new Map(customers.map(c => [c._id.toString(), c.name]))

  const view = (await khieuNaiKemMaDon(db, complaints)).map(c => ({
    ...c,
    customerName: c.customerId ? (customerNameById.get(c.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ'
  }))

  return reply.view('complaints.pug', {
    user: req.user, complaints: view, statusFilter, counts, statuses: DANH_SACH_TRANG_THAI_KHIEU_NAI
  })
})


// [Công dụng] Chi tiết khiếu nại phía nhân viên và bước xử lý tiếp theo hợp lệ.
fastify.get('/complaints/detail/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = chuanHoaObjectId(req.params.id)
  const complaint = id ? await db.collection('complaints').findOne({ _id: id }) : null
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (!nhanVienCoQuyenXemKhieuNai(req, complaint)) {
    return reply.status(403).send('❌ Bạn không có quyền xem khiếu nại này')
  }

  const [customer, assignedStaff] = await Promise.all([
    complaint.customerId ? db.collection('customers').findOne({ _id: complaint.customerId }) : null,
    complaint.assignedTo ? db.collection('users').findOne({ _id: complaint.assignedTo }) : null
  ])
  const [view] = await khieuNaiKemMaDon(db, [complaint])

  // Bước tiếp theo hợp lệ ứng với trạng thái hiện tại (null khi đã đóng)
  const entry = Object.entries(HANH_DONG_KHIEU_NAI).find(([, rule]) => rule.from === complaint.status)
  const nextAction = entry ? { key: entry[0], ...entry[1] } : null

  return reply.view('complaint_detail.pug', {
    user: req.user,
    complaint: view,
    customer,
    assignedStaffName: assignedStaff ? (assignedStaff.name || assignedStaff.username) : 'Chưa phân công',
    nextAction,
    noteMax: DO_DAI_TOI_DA_GHI_CHU_KHIEU_NAI
  })
})


// Một route xử lý cả 4 bước: confirm | process | complete | close
// [Công dụng] Một route xử lý cả 4 bước (confirm | process | complete | close): kiểm tra thứ tự, bắt buộc nhập kết quả khi hoàn thành, ghi lịch sử.
fastify.post('/complaints/:id/:action', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const rule = HANH_DONG_KHIEU_NAI[req.params.action]
  if (!rule) return reply.status(404).send('❌ Thao tác không hợp lệ')

  const id = chuanHoaObjectId(req.params.id)
  const complaint = id ? await db.collection('complaints').findOne({ _id: id }) : null
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (!nhanVienCoQuyenXemKhieuNai(req, complaint)) {
    return reply.status(403).send('❌ Bạn không có quyền xử lý khiếu nại này')
  }

  const note = String((req.body && req.body.note) || '').trim().slice(0, DO_DAI_TOI_DA_GHI_CHU_KHIEU_NAI)
  if (rule.requireNote && !note) {
    return reply.status(400).send('❌ Vui lòng nhập kết quả xử lý trước khi hoàn thành khiếu nại')
  }

  const now = new Date()
  const set = { status: rule.to, updatedAt: now }
  if (req.params.action === 'confirm') {
    set.acknowledgedAt = now
    set.acknowledgedBy = chuanHoaObjectId(req.user.id)
    // Khiếu nại chưa có người phụ trách -> người xác nhận nhận luôn
    if (!complaint.assignedTo) set.assignedTo = chuanHoaObjectId(req.user.id)
  }
  if (req.params.action === 'complete') { set.resolution = note; set.resolvedAt = now }
  if (req.params.action === 'close') set.closedAt = now

  // Chỉ chuyển trạng thái nếu khiếu nại vẫn đang ở đúng bước trước đó
  // (2 người cùng bấm / khách vừa xóa khiếu nại thì không bị ghi đè).
  const result = await db.collection('complaints').updateOne(
    { _id: complaint._id, status: rule.from },
    {
      $set: set,
      $push: { history: { status: rule.to, note, byName: req.user.name || req.user.username, byRole: req.user.role, at: now } }
    }
  )
  if (result.matchedCount === 0) {
    return reply.status(409).send('❌ Khiếu nại vừa được cập nhật bởi người khác hoặc khách hàng đã xóa. Vui lòng tải lại trang.')
  }

  await ghiNhatKyHoatDong(db, {
    customerId: complaint.customerId, orderId: complaint.orderId, type: 'Khiếu nại',
    note: `Khiếu nại ${complaint.complaintCode}: ${complaint.status} → ${rule.to}${note ? ` (${note})` : ''}`,
    userId: req.user.id
  })
  reply.redirect(`/complaints/detail/${complaint._id}`)
})
