// =========Lịch nhắc chăm sóc khách hàng.==========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { NHAN_GIAI_DOAN_NHAC, TRANG_THAI_NHAC_LICH } = require('../cau_hinh/constants')
const { yeuCauNhanVien } = require('../trung_gian/auth')
const { boLocPhamVi, coQuyenThaoTacBanGhi, coQuyenTruyCapKhachHang } = require('../nghiep_vu/access')
const { ghiNhatKyHoatDong } = require('../nghiep_vu/activity')
const { khoangThoiGianNhacLich, sinhNhacBaoHanhSapHet } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId, dinhDangNgay, soNgayConLai } = require('../tien_ich/helpers')


// [Công dụng] tạo lịch nhắc chăm sóc/gọi lại khách thủ công với ngày hẹn.
fastify.post('/customers/:id/reminders', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const customerId = chuanHoaObjectId(req.params.id) // 1. Lấy ID khách hàng từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB
  // 2. Tìm khách hàng theo ID trong cơ sở dữ liệu MongoDB
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng') //
  // 3. Kiểm tra quyền thao tác trên khách hàng: Admin có quyền thao tác tất cả; nhân viên chỉ thao tác trên khách được phân công cho mình.
  if (!coQuyenTruyCapKhachHang(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }
  // 4. Lấy dữ liệu từ form gửi lên và lưu nhắc việc nếu có ngày hẹn
  const { dueDate, note } = req.body
  //5.Xác định nhân viên phụ trách lịch nhắc
  if (dueDate) {
    const owner = customer.assignedTo || chuanHoaObjectId(req.user.id)
    // 6. Lưu nhắc việc vào cơ sở dữ liệu MongoDB
    await fastify.mongo.db.collection('reminders').insertOne({
      customerId,
      dueDate,
      note: note || '',
      status: TRANG_THAI_NHAC_LICH[0],
      assignedTo: owner,
      createdBy: chuanHoaObjectId(req.user.id),
      createdAt: new Date()
    })
  }
  // 7. Chuyển hướng về trang chi tiết khách hàng sau khi lưu nhắc việc thành công
  reply.redirect(`/customers/detail/${req.params.id}`)
})

// [Công dụng] Hiển thị danh sách lịch nhắc
fastify.get('/reminders', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  await sinhNhacBaoHanhSapHet() // cập nhật lịch bảo hành sắp hết hạn trước khi hiển thị
  // 1.kiem tra  trạng thái lịch nhắc: "Đã hoàn thành" hay "Chờ thực hiện"
  const showDone = req.query.filter === 'done'
  // 2. Xác định phạm vi quyền truy cập: Admin có thể xem tất cả; nhân viên chỉ xem lịch nhắc được phân công cho mình.
  const filter = { ...boLocPhamVi(req, 'assignedTo') } //Tạo điều kiện truy vấn theo nhân viên phụ trách.
  filter.status = showDone ? 'Đã hoàn thành' : 'Chờ thực hiện'  //Nếu showDone = true, chỉ lấy lịch đã hoàn thành.Nếu showDone = false, chỉ lấy lịch chờ thực hiện.
  // 3. Lọc theo giai đoạn chăm sóc
  const stageKeys = Object.keys(NHAN_GIAI_DOAN_NHAC) //Lấy danh sách tên các thuộc tính trong object NHAN_GIAI_DOAN_NHAC.
  const stage = stageKeys.includes(req.query.stage) || req.query.stage === 'other' ? req.query.stage : '' //Kiểm tra giá trị giai đoạn trên URL có nằm trong danh sách hợp lệ không.

  // 4. Xác định khoảng thời gian
  const ranges = khoangThoiGianNhacLich()
  // 5. Lọc khoảng thời gian theo trạng thái
  const periodKeys = showDone ? ['today', 'week', 'month'] : ['today', 'overdue', 'week', 'month']
  const period = periodKeys.includes(req.query.period) ? req.query.period : '' //Kiểm tra khoảng thời gian trên URL có hợp lệ hay không.
  // 6. Tạo điều kiện lọc theo khoảng thời gian và giai đoạn
  const periodFilter = period ? { dueDate: ranges[period] } : {}
  // 7. Tạo điều kiện lọc theo giai đoạn
  const stageFilter = stage === 'other' ? { source: { $nin: stageKeys } } : (stage ? { source: stage } : {})
  // 8. Kết nối cơ sở dữ liệu MongoDB và truy vấn danh sách lịch nhắc
  const remindersCol = fastify.mongo.db.collection('reminders')

  // 9. Đếm số lịch từng giai đoạn (cùng phạm vi quyền + trạng thái + khoảng thời gian đang chọn, chưa lọc giai đoạn)
  const countRows = await remindersCol.aggregate([
    { $match: { ...filter, ...periodFilter } },
    { $group: { _id: '$source', n: { $sum: 1 } } }
  ]).toArray()
  //10. Khởi tạo object đếm số lượng
  const stageCounts = { all: 0, other: 0 }
  for (const k of stageKeys) stageCounts[k] = 0
  // 11. Tính số lượng từng giai đoạn
  for (const row of countRows) {
    stageCounts.all += row.n
    if (stageKeys.includes(row._id)) stageCounts[row._id] += row.n
    else stageCounts.other += row.n
  }
  // 12. Tạo danh sách tab giai đoạn với số lượng tương ứng
  const stageTabs = [
    { key: '', label: 'Tất cả', count: stageCounts.all },
    ...stageKeys.map(k => ({ key: k, label: NHAN_GIAI_DOAN_NHAC[k].label, bg: NHAN_GIAI_DOAN_NHAC[k].bg, color: NHAN_GIAI_DOAN_NHAC[k].color, count: stageCounts[k] })),
    { key: 'other', label: 'Khác', count: stageCounts.other }
  ]

  //13. Đếm số việc theo khoảng thời gian (cùng phạm vi quyền + trạng thái + giai đoạn đang chọn)
  const [cntAll, cntToday, cntOverdue, cntWeek, cntMonth] = await Promise.all([
    remindersCol.countDocuments({ ...filter, ...stageFilter }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.today }),
    showDone ? 0 : remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.overdue }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.week }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.month })
  ])
  //mảng chứa các tab lọc theo thời gian.
  const periodTabs = [
    { key: '', label: 'Tất cả', count: cntAll },
    { key: 'today', label: 'Công việc hôm nay', count: cntToday, highlight: true, hint: 'Số việc có hẹn hôm nay' },
    ...(showDone ? [] : [{ key: 'overdue', label: 'Quá hạn', count: cntOverdue, highlight: true, hint: 'Số việc đã quá ngày hẹn mà chưa làm' }]),
    { key: 'week', label: 'Công việc tuần này', count: cntWeek },
    { key: 'month', label: 'Công việc tháng này', count: cntMonth }
  ]
  //14.Truy vấn và chuẩn bị danh sách lịch nhắc
  //14.1 Lấy danh sách lịch nhắc
  const reminders = await remindersCol
    .find({ ...filter, ...stageFilter, ...periodFilter })
    .sort({ dueDate: 1 })
    .toArray()
  //14.2 Lấy danh sách khách hàng liên quan để hiển thị tên thay vì ID
  const customerIds = reminders.filter(r => r.customerId).map(r => r.customerId)
  const customers = customerIds.length //Nếu có ID khách hàng thì truy vấn collection customers.
    ? await fastify.mongo.db.collection('customers').find({ _id: { $in: customerIds } }).toArray()
    : []
  const customerById = new Map(customers.map(c => [c._id.toString(), c])) //Tạo Map liên kết ID khách hàng với toàn bộ thông tin khách hàng.
  //14.3 Chuẩn bị dữ liệu hiển thị cho giao diện
  const remindersView = reminders.map(r => {
    const days = soNgayConLai(r.dueDate)
    return {
      ...r,
      dueDateText: dinhDangNgay(r.dueDate),
      customer: r.customerId ? customerById.get(r.customerId.toString()) : null,
      stage: NHAN_GIAI_DOAN_NHAC[r.source] || null,
      isOverdue: r.status !== 'Đã hoàn thành' && days !== null && days < 0
    }
  })
  //15. Trả về view reminders.pug với dữ liệu đã xử lý
  return reply.view('reminders.pug', { reminders: remindersView, user: req.user, showDone, stage, stageTabs, period, periodTabs })
})

// [Công dụng] Danh sách hình thức chăm sóc ( gọi điện , SMS/Zalo, Khác) để hiển thị trong form hoàn thành lịch nhắc.
const HINH_THUC_CHAM_SOC = [
  { value: 'Gọi điện', activityType: 'Gọi điện tư vấn' },
  { value: 'SMS/Zalo', activityType: 'Nhắn tin/Zalo' },
  { value: 'Khác', activityType: 'Khác' }
]


// [Công dụng] Kiểm tra đường dẫn quay lại hợp lệ, nếu không hợp lệ thì mặc định về /reminders. Đường dẫn hợp lệ là: /reminders, /reminders?..., /customers/detail/:id (id là ObjectId 24 ký tự).
const MAU_DUONG_DAN_QUAY_LAI_NHAC_LICH = /^\/(reminders(\?[A-Za-z0-9=&_-]*)?|customers\/detail\/[a-f0-9]{24})$/ //Khai báo biểu thức chính quy 


// [Công dụng] Kiểm tra đường dẫn 'back' hợp lệ, không hợp lệ thì về /reminders.
function duongDanQuayLaiNhacLich(value) {
  const v = String(value || '')
  return MAU_DUONG_DAN_QUAY_LAI_NHAC_LICH.test(v) ? v : '/reminders'
}


// [Công dụng] Đánh dấu hoàn thành lịch nhắc
fastify.post('/reminders/done/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  //Khởi tạo dữ liệu
  const db = fastify.mongo.db //1. Kết nối cơ sở dữ liệu MongoDB
  const body = req.body || {} //2. Lấy dữ liệu từ form gửi lên
  const back = duongDanQuayLaiNhacLich(body.back) //3. Kiểm tra đường dẫn quay lại hợp lệ, nếu không hợp lệ thì mặc định về /reminders
  //4. Tìm lịch nhắc theo ID trong cơ sở dữ liệu MongoDB
  const id = chuanHoaObjectId(req.params.id)
  const reminder = id ? await db.collection('reminders').findOne({ _id: id }) : null
  if (!reminder) return reply.status(404).send('❌ Không tìm thấy lịch nhắc')
  //5. Tìm khách hàng liên quan
  const customer = reminder.customerId ? await db.collection('customers').findOne({ _id: reminder.customerId }) : null
  //6.Kiểm tra quyền hoàn thành lịch 
  if (!(coQuyenThaoTacBanGhi(req, reminder) || (customer && coQuyenTruyCapKhachHang(req, customer)))) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên lịch nhắc này')
  }
  //7.Kiểm tra lịch đã hoàn thành chưa.Nếu lịch đã hoàn thành thì chuyển hướng về trang trước.
  if (reminder.status === TRANG_THAI_NHAC_LICH[1]) return reply.redirect(back)
  //8.Bắt buộc chọn hình thức chăm sóc
  const method = HINH_THUC_CHAM_SOC.find(m => m.value === body.method)
  if (!method) return reply.status(400).send('❌ Vui lòng chọn hình thức chăm sóc (Gọi điện, SMS/Zalo hoặc Khác) trước khi đánh dấu xong')

  // 9. Cập nhật trạng thái lịch nhắc thành "Đã hoàn thành" và lưu thông tin hoàn thành
  const result = await db.collection('reminders').updateOne(
    { _id: reminder._id, status: { $ne: TRANG_THAI_NHAC_LICH[1] } },
    { $set: {
      status: TRANG_THAI_NHAC_LICH[1],
      completedAt: new Date(),
      completedBy: chuanHoaObjectId(req.user.id),
      completionMethod: method.value
    } }
  )
  // 10.Kiểm tra kết quả cập nhật
  if (result.modifiedCount === 0) return reply.redirect(back)

  // 11. Ghi lịch sử chăm sóc khách hàng
  if (reminder.customerId) {
    const stageLabel = NHAN_GIAI_DOAN_NHAC[reminder.source] ? ` (${NHAN_GIAI_DOAN_NHAC[reminder.source].label})` : ''
    await ghiNhatKyHoatDong(db, {
      customerId: reminder.customerId,
      orderId: reminder.orderId,
      type: method.activityType,
      note: `Hoàn thành lịch chăm sóc${stageLabel} bằng ${method.value}: ${reminder.note || ''}`.trim(),
      userId: req.user.id
    })
  }
  // 12. Chuyển hướng về trang trước sau khi hoàn thành lịch nhắc thành công
  reply.redirect(back)
})


// [Công dụng] Xóa một lịch nhắc.
fastify.get('/reminders/delete/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  await fastify.mongo.db.collection('reminders').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/reminders')
})
