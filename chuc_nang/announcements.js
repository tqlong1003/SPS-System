// =====Thông báo: phía nhân viên (/announcements) và phía khách hàng (/my/announcements).=======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { chiKhachHang, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO, DO_DAI_TOI_DA_TIEU_DE_THONG_BAO, MAU_NGAY } = require('../cau_hinh/quy_dinh')
const { boLocPhamVi } = require('../nghiep_vu/access')
const { DOI_TUONG_THONG_BAO, LOAI_THONG_BAO, coQuyenQuanLyThongBao, duLieuFormThongBao, thongBaoChoXem, vanBanDoiTuongThongBao } = require('../nghiep_vu/announcements')
const { layKhachHangCuaToi } = require('../nghiep_vu/portal')
const { chuanHoaObjectId, chuyenChuoiNgayCucBo, dinhDangNgayGio, laSinhNhatThangNay } = require('../tien_ich/helpers')


// ---------- PHÍA NHÂN VIÊN / ADMIN ----------
// [Công dụng] Danh sách thông báo đã gửi kèm thống kê số khách đã nhận/đã đọc.
fastify.get('/announcements', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const filter = req.user.role === 'admin' ? {} : { createdBy: chuanHoaObjectId(req.user.id) }
  const announcements = await db.collection('announcements').find(filter).sort({ createdAt: -1 }).toArray()

  // Thống kê số khách đã nhận / đã đọc cho từng thông báo
  const statRows = announcements.length
    ? await db.collection('announcement_recipients').aggregate([
        { $match: { announcementId: { $in: announcements.map(a => a._id) } } },
        { $group: { _id: '$announcementId', total: { $sum: 1 }, read: { $sum: { $cond: [{ $ne: ['$readAt', null] }, 1, 0] } } } }
      ]).toArray()
    : []
  const statById = new Map(statRows.map(r => [r._id.toString(), r]))

  return reply.view('announcements.pug', {
    user: req.user,
    announcements: announcements.map(a => {
      const stat = statById.get(a._id.toString())
      return { ...thongBaoChoXem(a), total: stat ? stat.total : 0, readCount: stat ? stat.read : 0 }
    })
  })
})


// [Công dụng] Hiển thị form soạn thông báo.
fastify.get('/announcements/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  return reply.view('announcement_form.pug', duLieuFormThongBao(req, { type: LOAI_THONG_BAO[0], audience: 'all' }))
})


// [Công dụng] Gửi thông báo: kiểm tra dữ liệu, xác định khách nhận theo phạm vi quyền, tạo bản ghi người nhận và ghi lịch sử lên hồ sơ từng khách.
fastify.post('/announcements/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const form = {
    type: LOAI_THONG_BAO.includes(body.type) ? body.type : LOAI_THONG_BAO[0],
    audience: DOI_TUONG_THONG_BAO.includes(body.audience) ? body.audience : 'all',
    title: String(body.title || '').trim(),
    content: String(body.content || '').trim(),
    validUntil: String(body.validUntil || '').trim()
  }
  const baoLoi = message => reply.view('announcement_form.pug', duLieuFormThongBao(req, form, message))

  if (!form.title) return baoLoi('Vui lòng nhập tiêu đề thông báo!')
  if (form.title.length > DO_DAI_TOI_DA_TIEU_DE_THONG_BAO) return baoLoi(`Tiêu đề tối đa ${DO_DAI_TOI_DA_TIEU_DE_THONG_BAO} ký tự!`)
  if (!form.content) return baoLoi('Vui lòng nhập nội dung thông báo!')
  if (form.content.length > DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO) return baoLoi(`Nội dung tối đa ${DO_DAI_TOI_DA_NOI_DUNG_THONG_BAO} ký tự!`)
  if (form.validUntil) {
    if (!MAU_NGAY.test(form.validUntil)) return baoLoi('Hạn áp dụng không hợp lệ!')
    if (form.validUntil < chuyenChuoiNgayCucBo(new Date())) return baoLoi('Hạn áp dụng không được nằm trong quá khứ!')
  }

  // Xác định khách nhận: phạm vi theo vai trò (admin: tất cả, nhân viên: khách mình phụ trách)
  const scopedCustomers = await db.collection('customers').find({ ...boLocPhamVi(req, 'assignedTo') }).toArray()
  const targets = form.audience === 'birthday'
    ? scopedCustomers.filter(c => laSinhNhatThangNay(c.birthDate))
    : scopedCustomers
  const receivers = targets.filter(c => c.userId)
  const skippedNoAccount = targets.length - receivers.length

  if (receivers.length === 0) {
    return baoLoi(targets.length === 0
      ? 'Không có khách hàng nào thuộc đối tượng nhận này!'
      : `Có ${targets.length} khách hàng thuộc đối tượng này nhưng chưa ai có tài khoản đăng nhập nên chưa thể nhận thông báo.`)
  }

  const now = new Date()
  const { insertedId } = await db.collection('announcements').insertOne({
    title: form.title,
    content: form.content,
    type: form.type,
    audience: form.audience,
    audienceText: vanBanDoiTuongThongBao(req, form.audience),
    validUntil: form.validUntil || '',
    recipientCount: receivers.length,
    skippedNoAccount,
    createdBy: chuanHoaObjectId(req.user.id),
    createdByName: req.user.name || req.user.username,
    createdAt: now
  })

  try {
    await db.collection('announcement_recipients').insertMany(
      receivers.map(c => ({ announcementId: insertedId, customerId: c._id, readAt: null, createdAt: now }))
    )
  } catch (err) {
    // Gửi lỗi giữa chừng -> gỡ thông báo để không còn bản ghi "ma"
    await db.collection('announcement_recipients').deleteMany({ announcementId: insertedId }).catch(() => {})
    await db.collection('announcements').deleteOne({ _id: insertedId }).catch(() => {})
    throw err
  }

  // Để lại dấu vết trên hồ sơ từng khách hàng (giống các mốc chăm sóc khác của CRM)
  await db.collection('activities').insertMany(receivers.map(c => ({
    customerId: c._id,
    orderId: null,
    type: 'Thông báo',
    note: `Đã gửi thông báo "${form.title}" (${form.type})`,
    createdBy: chuanHoaObjectId(req.user.id),
    createdAt: now
  })))

  reply.redirect(`/announcements/detail/${insertedId}`)
})


// [Công dụng] Chi tiết thông báo và danh sách khách đã đọc/chưa đọc.
fastify.get('/announcements/detail/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = chuanHoaObjectId(req.params.id)
  const announcement = id ? await db.collection('announcements').findOne({ _id: id }) : null
  if (!announcement) return reply.status(404).send('❌ Không tìm thấy thông báo')
  if (!coQuyenQuanLyThongBao(req, announcement)) {
    return reply.status(403).send('❌ Bạn chỉ xem được thông báo do chính mình gửi')
  }

  const recipients = await db.collection('announcement_recipients').find({ announcementId: id }).toArray()
  const customers = recipients.length
    ? await db.collection('customers').find({ _id: { $in: recipients.map(r => r.customerId) } }).toArray()
    : []
  const customerById = new Map(customers.map(c => [c._id.toString(), c]))

  const recipientsView = recipients.map(r => {
    const c = customerById.get(r.customerId.toString())
    return {
      customerId: r.customerId,
      customerName: c ? c.name : 'Khách hàng đã bị xóa',
      customerPhone: c ? c.phone : '',
      isRead: !!r.readAt,
      readAtText: dinhDangNgayGio(r.readAt)
    }
  }).sort((a, b) => Number(a.isRead) - Number(b.isRead) || a.customerName.localeCompare(b.customerName, 'vi'))

  return reply.view('announcement_detail.pug', {
    user: req.user,
    announcement: thongBaoChoXem(announcement),
    recipients: recipientsView,
    readCount: recipientsView.filter(r => r.isRead).length
  })
})


// Thu hồi (xóa) thông báo: khách sẽ không còn thấy thông báo này nữa
// [Công dụng] Thu hồi (xóa) thông báo, khách không còn thấy nữa.
fastify.post('/announcements/delete/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = chuanHoaObjectId(req.params.id)
  const announcement = id ? await db.collection('announcements').findOne({ _id: id }) : null
  if (!announcement) return reply.status(404).send('❌ Không tìm thấy thông báo')
  if (!coQuyenQuanLyThongBao(req, announcement)) {
    return reply.status(403).send('❌ Bạn chỉ xóa được thông báo do chính mình gửi')
  }

  await db.collection('announcement_recipients').deleteMany({ announcementId: id })
  await db.collection('announcements').deleteOne({ _id: id })
  reply.redirect('/announcements')
})


// ---------- PHÍA KHÁCH HÀNG ----------
// [Công dụng] Danh sách thông báo của khách.
fastify.get('/my/announcements', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await layKhachHangCuaToi(req)
  const recipients = customer
    ? await db.collection('announcement_recipients').find({ customerId: customer._id }).sort({ createdAt: -1 }).limit(100).toArray()
    : []
  const announcements = recipients.length
    ? await db.collection('announcements').find({ _id: { $in: recipients.map(r => r.announcementId) } }).toArray()
    : []
  const announcementById = new Map(announcements.map(a => [a._id.toString(), a]))

  const items = recipients
    .map(r => {
      const a = announcementById.get(r.announcementId.toString())
      return a ? { ...thongBaoChoXem(a), isRead: !!r.readAt } : null
    })
    .filter(Boolean)

  return reply.view('announcements.pug', { user: req.user, customer, announcements: items })
})


// Mở thông báo = đánh dấu đã đọc. Chỉ xem được thông báo ĐÃ GỬI CHO CHÍNH MÌNH (kiểm tra qua bản ghi recipient).
// [Công dụng] Khách mở thông báo = đánh dấu đã đọc; chỉ xem được thông báo đã gửi cho chính mình.
fastify.get('/my/announcements/:id', { preHandler: [xacThuc, chiKhachHang] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await layKhachHangCuaToi(req)
  const id = chuanHoaObjectId(req.params.id)
  if (!customer || !id) return reply.status(404).send('❌ Không tìm thấy thông báo')

  const recipient = await db.collection('announcement_recipients').findOne({ announcementId: id, customerId: customer._id })
  const announcement = recipient ? await db.collection('announcements').findOne({ _id: id }) : null
  if (!announcement) return reply.status(404).send('❌ Không tìm thấy thông báo')

  if (!recipient.readAt) {
    await db.collection('announcement_recipients').updateOne(
      { _id: recipient._id, readAt: null },
      { $set: { readAt: new Date() } }
    )
  }

  // Số thông báo chưa đọc trên menu do hook reply.view tự nạp (chạy sau khi đã đánh dấu đọc)
  return reply.view('announcement_detail.pug', {
    user: req.user,
    announcement: thongBaoChoXem(announcement)
  })
})
