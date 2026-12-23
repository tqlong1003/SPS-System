// ==========Phiếu bảo hành.==========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { laAdmin, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { boLocPhamVi, coQuyenThaoTacBanGhi, xacDinhNguoiPhuTrach } = require('../nghiep_vu/access')
const { ghiNhatKyHoatDong } = require('../nghiep_vu/activity')
const { sinhNhacBaoHanhSapHet } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId, chuyenGiaTriNhapNgay, congThang, soNgayConLai, taoRegexChuaTuKhoa, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')


// [Công dụng] Danh sách phiếu bảo hành, tìm theo mã, lọc sắp hết hạn trong 30 ngày.
fastify.get('/warranties', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = taoRegexChuaTuKhoa(searchKeyword)
  const filter = { ...boLocPhamVi(req, 'assignedTo') }
  if (searchRegex) filter.warrantyCode = searchRegex

  let warranties = await fastify.mongo.db.collection('warranties').find(filter).sort({ purchaseDate: -1 }).toArray()

  const showExpiringOnly = req.query.filter === 'expiring'
  if (showExpiringOnly) {
    warranties = warranties.filter(w => {
      const days = soNgayConLai(w.expiryDate)
      return days !== null && days >= 0 && days <= 30
    })
  }

  const customers = await fastify.mongo.db.collection('customers').find().toArray()
  const customerNameById = new Map(customers.map(c => [c._id.toString(), c.name]))

  // Lấy mã đơn hàng cho từng phiếu (nhiều phiếu có thể cùng thuộc 1 đơn)
  const orderIds = [...new Set(warranties.filter(w => w.orderId).map(w => String(w.orderId)))].map(id => new ObjectId(id))
  const orderDocs = orderIds.length
    ? await fastify.mongo.db.collection('orders').find({ _id: { $in: orderIds } }, { projection: { orderCode: 1 } }).toArray()
    : []
  const orderCodeById = new Map(orderDocs.map(o => [o._id.toString(), o.orderCode]))

  const warrantiesView = warranties.map(w => ({
    ...w,
    customerName: w.customerId ? (customerNameById.get(w.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ',
    orderCode: w.orderId ? (orderCodeById.get(w.orderId.toString()) || null) : null,
    effectiveStatus: trangThaiBaoHanhThucTe(w)
  }))

  return reply.view('warranties.pug', { warranties: warrantiesView, user: req.user, searchKeyword, showExpiringOnly })
})


// [Công dụng] Form tạo bảo hành - chỉ tạo từ đơn hàng, ẩn các sản phẩm đã có phiếu bảo hành.
fastify.get('/warranties/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const orderId = req.query.orderId ? chuanHoaObjectId(req.query.orderId) : null
  let order = null
  let orderCustomer = null
  if (orderId) {
    order = await fastify.mongo.db.collection('orders').findOne({ _id: orderId })
    if (order && order.customerId) {
      orderCustomer = await fastify.mongo.db.collection('customers').findOne({ _id: order.customerId })
    }
  }
  // Phiếu bảo hành chỉ được tạo từ đơn hàng (nút "Tạo bảo hành" ở mục đơn hàng bán)
  if (!order) return reply.redirect('/orders')
  const defaultPurchaseDate = order ? chuyenGiaTriNhapNgay(order.createdAt) : ''

  // Mỗi sản phẩm trong 1 đơn chỉ được tạo bảo hành 1 lần: loại các sản phẩm đã có phiếu khỏi danh sách chọn
  let availableItems = []
  let warrantiedItems = []
  if (order) {
    //Tìm các phiếu bảo hành đã có của đơn này
    const existing = await fastify.mongo.db.collection('warranties')
      .find({ orderId: order._id }, { projection: { productId: 1 } }).toArray()
      //Gom ID các sản phẩm đã có phiếu
    const warrantiedIds = new Set(existing.filter(w => w.productId).map(w => String(w.productId)))
    //Chia sản phẩm trong đơn thành 2 nhóm (đây là chỗ loại bỏ) 
    //Dấu ! nghĩa là chỉ giữ lại sản phẩm chưa có phiếu
    const items = order.items || []
    availableItems = items.filter(i => i.productId && !warrantiedIds.has(String(i.productId)))
    warrantiedItems = items.filter(i => i.productId && warrantiedIds.has(String(i.productId)))
  }
  return reply.view('warranty_add.pug', { order, orderCustomer, defaultPurchaseDate, availableItems, warrantiedItems, user: req.user })
})


// [Công dụng] Lưu phiếu bảo hành: kiểm tra sản phẩm thuộc đơn, mỗi sản phẩm/đơn chỉ 1 phiếu, tính ngày hết hạn, ghi lịch sử.
fastify.post('/warranties/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const { customerId, productId, purchaseDate, warrantyMonths, status, note, orderId } = req.body
  if (!orderId) return reply.status(400).send('❌ Phiếu bảo hành phải được tạo từ một đơn hàng')
  const months = Number(warrantyMonths) || 12
  const purchase = purchaseDate || new Date().toISOString().slice(0, 10)

  // Nếu tạo từ một đơn hàng, lấy đúng tên sản phẩm đã bán trong đơn (dữ liệu gốc, đáng tin
  // hơn việc tra lại kho vì sản phẩm trong kho có thể đã đổi tên/bị xóa sau khi bán).
  const resolvedProductId = productId ? chuanHoaObjectId(productId) : null
  const orderObjectId = chuanHoaObjectId(orderId)
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: orderObjectId })
  const item = order && (order.items || []).find(i => i.productId && String(i.productId) === String(productId))
  if (!item) return reply.status(400).send('❌ Sản phẩm này không thuộc đơn hàng đã chọn')

  // Mỗi sản phẩm trong mỗi đơn hàng chỉ được tạo bảo hành 1 lần
  const duplicate = await fastify.mongo.db.collection('warranties').findOne({
    orderId: orderObjectId,
    productId: resolvedProductId
  })
  if (duplicate) {
    return reply.status(400).send(`❌ Sản phẩm "${item.productName}" trong đơn hàng này đã có phiếu bảo hành ${duplicate.warrantyCode}, không thể tạo thêm`)
  }
  const productName = item.productName

  const owner = await xacDinhNguoiPhuTrach(fastify.mongo.db, customerId, req.user.id)
  const warrantyCode = `BH-${Date.now().toString().slice(-6)}`

  await fastify.mongo.db.collection('warranties').insertOne({
    warrantyCode,
    customerId: chuanHoaObjectId(customerId),
    orderId: chuanHoaObjectId(orderId),
    productId: resolvedProductId,
    productName,
    purchaseDate: purchase,
    warrantyMonths: months,
    expiryDate: congThang(purchase, months),
    status: status || 'Còn bảo hành',
    assignedTo: owner,
    note: note || '',
    createdAt: new Date()
  })

  await ghiNhatKyHoatDong(fastify.mongo.db, {
    customerId,
    orderId: orderId || null,
    type: 'Bảo hành',
    note: `Tạo phiếu bảo hành ${warrantyCode} cho ${productName}`,
    userId: req.user.id
  })

  await sinhNhacBaoHanhSapHet({ force: true })
  reply.redirect('/warranties')
})


// [Công dụng] Hiển thị form sửa phiếu bảo hành (kiểm tra quyền).
fastify.get('/warranties/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const warranty = await fastify.mongo.db.collection('warranties').findOne({ _id: new ObjectId(req.params.id) })
  if (!warranty) return reply.status(404).send('❌ Không tìm thấy phiếu bảo hành')
  if (!coQuyenThaoTacBanGhi(req, warranty)) return reply.status(403).send('❌ Bạn không có quyền sửa phiếu bảo hành này')
  const [customers, products] = await Promise.all([
    fastify.mongo.db.collection('customers').find().sort({ name: 1 }).toArray(),
    fastify.mongo.db.collection('products').find().sort({ name: 1 }).toArray()
  ])
  return reply.view('warranty_edit.pug', { warranty, customers, products, user: req.user })
})


// [Công dụng] Lưu sửa bảo hành: chống trùng sản phẩm trong cùng đơn, tính lại ngày hết hạn, ghi log khi đổi trạng thái.
fastify.post('/warranties/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const { customerId, productId, purchaseDate, warrantyMonths, status, note } = req.body
  const existing = await fastify.mongo.db.collection('warranties').findOne({ _id: new ObjectId(req.params.id) })
  if (!existing) return reply.status(404).send('❌ Không tìm thấy phiếu bảo hành')
  if (!coQuyenThaoTacBanGhi(req, existing)) return reply.status(403).send('❌ Bạn không có quyền sửa phiếu bảo hành này')
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: chuanHoaObjectId(productId) }) : null
  if (existing.orderId && product) {
    const duplicate = await fastify.mongo.db.collection('warranties').findOne({
      orderId: existing.orderId,
      productId: product._id,
      _id: { $ne: existing._id }
    })
    if (duplicate) {
      return reply.status(400).send(`❌ Sản phẩm "${product.name}" trong đơn hàng này đã có phiếu bảo hành ${duplicate.warrantyCode}, không thể trùng`)
    }
  }
  const months = Number(warrantyMonths) || 12
  const purchase = purchaseDate || ''
  const newStatus = status || 'Còn bảo hành'
  const owner = await xacDinhNguoiPhuTrach(fastify.mongo.db, customerId, req.user.id)

  await fastify.mongo.db.collection('warranties').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: {
        customerId: chuanHoaObjectId(customerId),
        productId: product ? product._id : null,
        productName: product ? product.name : 'Chưa rõ sản phẩm',
        purchaseDate: purchase,
        warrantyMonths: months,
        expiryDate: congThang(purchase, months),
        status: newStatus,
        assignedTo: owner,
        note: note || ''
      }
    }
  )

  if (existing && existing.status !== newStatus) {
    await ghiNhatKyHoatDong(fastify.mongo.db, {
      customerId,
      orderId: existing.orderId,
      type: 'Bảo hành',
      note: `Cập nhật bảo hành ${existing.warrantyCode}: ${existing.status} → ${newStatus}`,
      userId: req.user.id
    })
  }

  await sinhNhacBaoHanhSapHet({ force: true })
  reply.redirect('/warranties')
})


// [Công dụng] Xóa phiếu bảo hành (chỉ Admin).
fastify.get('/warranties/delete/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  await fastify.mongo.db.collection('warranties').deleteOne({ _id: new ObjectId(req.params.id) })
  await sinhNhacBaoHanhSapHet({ force: true })
  reply.redirect('/warranties')
})
