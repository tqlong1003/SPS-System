//====== Đơn hàng bán: danh sách, chi tiết, thêm/sửa, xác nhận, xóa.======

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { LICH_CHAM_SOC_SAU_BAN, TRANG_THAI_NHAC_LICH } = require('../cau_hinh/constants')
const { laAdmin, xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { boLocPhamVi, coQuyenThaoTacBanGhi, coQuyenTruyCapKhachHang, xacDinhNguoiPhuTrach } = require('../nghiep_vu/access')
const { ghiNhatKyHoatDong } = require('../nghiep_vu/activity')
const { dieuChinhTonKho, giuTonKho } = require('../nghiep_vu/inventory')
const { sinhNhacVongDoiKhachHang, taoNhacLichTuDong } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId, chuyenThanhMang, congNgayTuHomNay, dinhDangNgay, taoRegexChuaTuKhoa, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')


// [Công dụng] hiển thị danh sách đơn hàng bán
fastify.get('/orders', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  // 1.Lấy từ khóa tìm kiếm
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = taoRegexChuaTuKhoa(searchKeyword)
  //2.Tạo điều kiện lọc
  const filter = { ...boLocPhamVi(req, 'assignedTo') }
  if (searchRegex) filter.orderCode = searchRegex
  //3.Truy vấn MongoDB
  const orders = await fastify.mongo.db.collection('orders').find(filter).sort({ createdAt: -1 }).toArray()
  //4.Lấy thông tin khách hàng
  const customers = await fastify.mongo.db.collection('customers').find().toArray()
  const employess = fastify.mongo.db.collection('employees')
  const customerNameById = new Map(customers.map(c => [c._id.toString(), c.name]))
  //5.Chuẩn bị dữ liệu hiển thị
  const ordersView = orders.map(o => ({
    ...o,
    customerName: o.customerId ? (customerNameById.get(o.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ',
    itemSummary: (o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', '),
    createdAtText: dinhDangNgay(o.createdAt)
  }))
  //6.Trả dữ liệu về giao diện
  return reply.view('orders.pug', { orders: ordersView, user: req.user, searchKeyword })
})

// [Công dụng] Chi tiết đơn: khách, sản phẩm, bảo hành, lịch sử hoạt động liên quan.
fastify.get('/orders/detail/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const orderId = chuanHoaObjectId(req.params.id) //1.Lấy ID đơn hàng
  //2.Tìm đơn hàng trong mongo
  const order = orderId ? await fastify.mongo.db.collection('orders').findOne({ _id: orderId }) : null
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  //3.Kiểm tra quyền truy cập
  if (!coQuyenThaoTacBanGhi(req, order)) return reply.status(403).send('❌ Bạn không có quyền xem đơn hàng này')
  //4. Lấy dữ liệu liên quan
  const db = fastify.mongo.db
  const productIds = (order.items || []).map(i => i.productId).filter(Boolean)
  const [customer, assignedStaff, products, warranties, activities] = await Promise.all([
    order.customerId ? db.collection('customers').findOne({ _id: order.customerId }) : null,
    order.assignedTo ? db.collection('users').findOne({ _id: order.assignedTo }) : null,
    productIds.length ? db.collection('products').find({ _id: { $in: productIds } }).toArray() : [],
    db.collection('warranties').find({ orderId: order._id }).sort({ purchaseDate: -1 }).toArray(),
    db.collection('activities').find({ orderId: order._id }).sort({ createdAt: -1 }).toArray()
  ])
  //5.Tạo Map sản phẩm Tra cứu thông tin sản phẩm nhanh chóng thông qua ID.
  const productById = new Map(products.map(p => [p._id.toString(), p]))
  //6 . Xử lý từng sản phẩm trong đơn
  const itemsView = (order.items || []).map(i => {
    const p = i.productId ? productById.get(i.productId.toString()) : null
    return {
      productName: i.productName,
      quantity: i.quantity,
      sku: p ? p.sku : '',
      brand: p ? p.brand : '',
      productId: p ? p._id : null
    }
  })
  // 7. Lấy tên nhân viên trong lịch sử
  const staffIds = [...new Set(activities.filter(a => a.createdBy).map(a => a.createdBy.toString()))]
  //8.Lấy thông tin các nhân viên xuất hiện trong lịch sử.
  const staffList = staffIds.length
    ? await db.collection('users').find({ _id: { $in: staffIds.map(id => new ObjectId(id)) } }).toArray()
    : []
  //9. Tạo bảng tra cứu ID và tên nhân viên.
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))
  //10. Chuẩn bị lịch sử và bảo hành
  const activitiesView = activities.map(a => ({
    ...a,
    createdAtText: dinhDangNgay(a.createdAt),
    createdByName: a.createdBy ? (staffNameById.get(a.createdBy.toString()) || 'Nhân viên') : 'Hệ thống'
  }))
  //Bổ sung trạng thái bảo hành thực tế bằng helper trangThaiBaoHanhThucTe().
  const warrantiesView = warranties.map(w => ({ ...w, effectiveStatus: trangThaiBaoHanhThucTe(w) }))
  // 11. Trả dữ liệu về giao diện
  return reply.view('order_detail.pug', {
    order: {
      ...order,
      createdAtText: dinhDangNgay(order.createdAt),
      confirmedAtText: order.confirmedAt ? dinhDangNgay(order.confirmedAt) : ''
    },
    customer,
    assignedStaffName: assignedStaff ? (assignedStaff.name || assignedStaff.username) : 'Chưa phân công',
    items: itemsView,
    totalQuantity: itemsView.reduce((sum, i) => sum + (Number(i.quantity) || 0), 0),
    warranties: warrantiesView,
    activities: activitiesView,
    user: req.user
  })
})


// [Công dụng] Hiển thị form tạo đơn 
fastify.get('/orders/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  //1.Lấy khách hàng và sản phẩm cùng lúc:
  const [customers, products] = await Promise.all([
    fastify.mongo.db.collection('customers').find(boLocPhamVi(req, 'assignedTo')).sort({ name: 1 }).toArray(),
    fastify.mongo.db.collection('products').find().sort({ name: 1 }).toArray()
  ])
  //2.Hiển thị form tạo đơn
  return reply.view('order_add.pug', { customers, products, user: req.user, error: null, form: null })
})


// [Công dụng]Xử lý tạo đơn hàng, kiểm tra số lượng tồn kho, trừ kho và ghi nhận lịch sử.
fastify.post('/orders/add', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db // 1.Lấy dữ liệu từ form
  const { customerId, note } = req.body
  const productIds = chuyenThanhMang(req.body.productId)
  const quantities = chuyenThanhMang(req.body.quantity)

  // Tạo hàm hienThiTrangLoi:Khi có lỗi, tải lại dữ liệu khách hàng và sản phẩm, sau đó hiển thị form cùng thông báo lỗi.
  const hienThiTrangLoi = async message => {
    const [customers, products] = await Promise.all([
      db.collection('customers').find(boLocPhamVi(req, 'assignedTo')).sort({ name: 1 }).toArray(),
      db.collection('products').find().sort({ name: 1 }).toArray()
    ])
    //2. hiển thị forrm tạo đơn
    return reply.view('order_add.pug', {
      customers, products, user: req.user, error: message,
      form: {
        customerId: String(customerId || ''),
        note: note || '',
        rows: productIds.map((pid, i) => ({ productId: String(pid || ''), quantity: quantities[i] || 1 }))
      }
    })
  }

  // Gộp các dòng trùng sản phẩm (VD: chọn iPhone 15 ở 2 dòng) để kiểm tra kho theo TỔNG số lượng
  const merged = new Map() // 1.Tạo Map để lưu các sản phẩm sau khi gộp.
  for (let i = 0; i < productIds.length; i++) {
    const pid = chuanHoaObjectId(productIds[i])
    const qty = Math.floor(Number(quantities[i]) || 0)
    if (!pid || qty <= 0) continue
    //logic gộp sản phẩm trùng nhau.
    const key = pid.toString()
    if (merged.has(key)) {
      merged.get(key).quantity += qty
    } else {
      const product = await db.collection('products').findOne({ _id: pid })
      if (!product) continue
      merged.set(key, { product, quantity: qty })
    }
  }
  //2.Kiểm tra có sản phẩm hợp lệ không
  if (merged.size === 0) {
    return hienThiTrangLoi('Vui lòng chọn ít nhất một sản phẩm và số lượng hợp lệ.')
  }

  // 3.Kiểm tra tồn kho
  const problems = []
  for (const { product, quantity } of merged.values()) {
    const available = Math.max(0, Number(product.stockQty) || 0)
    if (available <= 0) {
      problems.push(`"${product.name}" đã hết hàng`)
    } else if (quantity > available) {
      problems.push(`"${product.name}" chỉ còn ${available} sản phẩm (bạn chọn ${quantity})`)
    }
  }
  if (problems.length) {
    return hienThiTrangLoi(`Đơn hàng này hiện không có sẵn: ${problems.join('; ')}.`)
  }
  //4.Chuẩn bị dữ liệu sản phẩm trong đơn
  const items = [...merged.values()].map(({ product, quantity }) => ({
    productId: product._id,
    productName: product.name,
    quantity
  }))

  // 5.Trừ tồn kho nguyên tử
  const reservation = await giuTonKho(items)
  if (!reservation.ok) {
    return hienThiTrangLoi(`Đơn hàng này hiện không có sẵn: "${reservation.failedItem.productName}" vừa hết hàng hoặc không đủ số lượng.`)
  }
  //6.Tạo mã đơn hàng và xác định nhân viên phụ trách
  const orderCode = `DH-${Date.now().toString().slice(-6)}`
  const owner = await xacDinhNguoiPhuTrach(db, customerId, req.user.id)
  //7.Lưu đơn hàng vào MongoDB,Dữ liệu đơn hàng được lưu trong collection orders.
  let insertedId
  try {
    const result = await db.collection('orders').insertOne({
      orderCode,
      customerId: chuanHoaObjectId(customerId),
      items,
      assignedTo: owner,
      note: note || '',
      status: 'open',
      createdAt: new Date(),
      updatedAt: new Date()
    })
    insertedId = result.insertedId
    //8.Hoàn kho nếu tạo đơn thất bại
  } catch (err) {
    // Tạo đơn lỗi -> hoàn lại kho đã trừ để không bị hụt hàng oan
    await dieuChinhTonKho(items, 1)
    throw err
  }
  //9 .Ghi lịch sử hoạt động,Ghi lại hoạt động tạo đơn hàng vào collection activities.
  await ghiNhatKyHoatDong(db, {
    customerId,
    orderId: insertedId,
    type: 'Đơn hàng',
    note: `Tạo đơn ${orderCode} - ${items.length} sản phẩm`,
    userId: req.user.id
  })
  //10. Chuyển về danh sách đơn hàng
  reply.redirect('/orders')
})

// [Công dụng] Chuẩn bị dữ liệu cho form sửa đơn.
async function taoDuLieuSuaDonHang(req, order, extra = {}) {
  const db = fastify.mongo.db
  const [customers, products] = await Promise.all([
    db.collection('customers').find({ $or: [boLocPhamVi(req, 'assignedTo'), { _id: order.customerId }] }).sort({ name: 1 }).toArray(),
    db.collection('products').find().sort({ name: 1 }).toArray()
  ])

  // Số lượng đơn này đang giữ của từng sản phẩm
  const items = (order.items || []).filter(i => i.productId)
  const held = new Map()
  for (const i of items) held.set(String(i.productId), (held.get(String(i.productId)) || 0) + Number(i.quantity || 0))

  // Số lượng tối đa được chọn = tồn kho hiện tại + số đơn này đang giữ
  const productOptions = products.map(p => ({
    id: String(p._id),
    name: p.name,
    available: Math.max(0, Number(p.stockQty) || 0) + (held.get(String(p._id)) || 0)
  }))

  // Sản phẩm đã bị xóa khỏi kho vẫn phải hiện đúng tên (chỉ giữ nguyên hoặc giảm)
  const known = new Set(productOptions.map(p => p.id))
  for (const i of items) {
    const id = String(i.productId)
    if (known.has(id)) continue
    known.add(id)
    productOptions.push({ id, name: `${i.productName} (đã xóa khỏi kho)`, available: held.get(id) })
  }

  return {
    user: req.user,
    order,
    customers,
    productOptions,
    rows: items.map(i => ({ productId: String(i.productId), quantity: i.quantity })),
    error: null,
    ...extra
  }
}


// [Công dụng] Hiển thị form sửa đơn (kiểm tra quyền).
fastify.get('/orders/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const orderId = chuanHoaObjectId(req.params.id)
  const order = orderId ? await fastify.mongo.db.collection('orders').findOne({ _id: orderId }) : null
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!coQuyenThaoTacBanGhi(req, order)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')
  return reply.view('order_edit.pug', await taoDuLieuSuaDonHang(req, order))
})


// [Công dụng] Lưu sửa đơn: khách hàng, ghi chú, sản phẩm (kể cả đơn đã xác nhận) và chỉnh tồn kho theo chênh lệch.
fastify.post('/orders/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const db = fastify.mongo.db
  const orderId = chuanHoaObjectId(req.params.id)
  const existing = orderId ? await db.collection('orders').findOne({ _id: orderId }) : null
  if (!existing) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!coQuyenThaoTacBanGhi(req, existing)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')

  const body = req.body || {}
  const note = String(body.note || '')
  const customerId = chuanHoaObjectId(body.customerId)
  const customer = customerId ? await db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(400).send('❌ Khách hàng không hợp lệ')

  // Người phụ trách không sửa tay: chỉ đổi theo khách khi đơn được chuyển sang khách khác
  let owner = existing.assignedTo
  if (String(customer._id) !== String(existing.customerId)) {
    if (!coQuyenTruyCapKhachHang(req, customer)) return reply.status(403).send('❌ Khách hàng này do nhân viên khác phụ trách')
    owner = await xacDinhNguoiPhuTrach(db, customer._id, existing.assignedTo || req.user.id)
  }

  let items = existing.items || []
  const increases = [] // cần trừ thêm kho
  const decreases = [] // cần hoàn lại kho
  const changes = []

  const productIds = chuyenThanhMang(body.productId)
  const quantities = chuyenThanhMang(body.quantity)
  const hienThiLoi = async message => reply.view('order_edit.pug', await taoDuLieuSuaDonHang(req, { ...existing, customerId, note }, {
    error: message,
    rows: productIds.map((pid, i) => ({ productId: String(pid || ''), quantity: quantities[i] || 1 }))
  }))

  // Gộp các dòng trùng sản phẩm
  const wanted = new Map()
  for (let i = 0; i < productIds.length; i++) {
    const pid = chuanHoaObjectId(productIds[i])
    const qty = Math.floor(Number(quantities[i]) || 0)
    if (!pid || qty <= 0) continue
    wanted.set(String(pid), (wanted.get(String(pid)) || 0) + qty)
  }
  if (!wanted.size) return hienThiLoi('Đơn hàng phải có ít nhất một sản phẩm với số lượng hợp lệ.')

  const old = new Map()
  for (const item of items.filter(i => i.productId)) {
    const key = String(item.productId)
    const prev = old.get(key)
    old.set(key, { ...item, quantity: Number(item.quantity || 0) + (prev ? prev.quantity : 0) })
  }

  // Sản phẩm đã có phiếu bảo hành thì không được bỏ khỏi đơn (tránh phiếu bảo hành sai máy)
  const warranties = await db.collection('warranties').find({ orderId: existing._id }).toArray()
  const locked = warranties.find(w => old.has(String(w.productId)) && !wanted.has(String(w.productId)))
  if (locked) return hienThiLoi(`"${locked.productName}" đã có phiếu bảo hành ${locked.warrantyCode}. Hãy nhờ admin xóa phiếu này rồi sửa lại đơn.`)

  const newItems = []
  for (const [key, quantity] of wanted) {
    let base = old.get(key)
    if (!base) {
      const product = await db.collection('products').findOne({ _id: chuanHoaObjectId(key) })
      if (!product) return hienThiLoi('Có sản phẩm không còn tồn tại trong kho.')
      base = { productId: product._id, productName: product.name }
    }
    newItems.push({ productId: base.productId, productName: base.productName, quantity })
  }

  for (const key of new Set([...old.keys(), ...wanted.keys()])) {
    const before = old.has(key) ? old.get(key).quantity : 0
    const after = wanted.get(key) || 0
    if (after === before) continue
    const { productId, productName } = old.get(key) || newItems.find(i => String(i.productId) === key)
    const target = after > before ? increases : decreases
    target.push({ productId, productName, quantity: Math.abs(after - before) })
    changes.push(`${productName}: ${before} → ${after}`)
  }

  // Trừ phần tăng thêm trước; không đủ hàng thì không lưu gì cả
  const reservation = await giuTonKho(increases)
  if (!reservation.ok) return hienThiLoi(`"${reservation.failedItem.productName}" không đủ số lượng trong kho.`)

  items = [...items.filter(i => !i.productId), ...newItems]

  // Chỉ lưu nếu đơn chưa bị người khác sửa / xác nhận trong lúc này
  let result
  try {
    result = await db.collection('orders').updateOne(
      { _id: existing._id, status: existing.status, updatedAt: existing.updatedAt || null },
      { $set: { customerId, assignedTo: owner, items, note, updatedAt: new Date() } }
    )
  } catch (err) {
    await dieuChinhTonKho(increases, 1)
    throw err
  }
  if (result.matchedCount === 0) {
    await dieuChinhTonKho(increases, 1)
    return reply.status(409).send('❌ Đơn hàng vừa được người khác cập nhật. Vui lòng tải lại trang.')
  }
  await dieuChinhTonKho(decreases, 1)

  // Cập nhật tên sản phẩm trong các lịch chăm sóc chưa làm của đơn này
  if (changes.length) {
    const tomTat = list => (list || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
    const pending = await db.collection('reminders').find({ orderId: existing._id, status: TRANG_THAI_NHAC_LICH[0] }).toArray()
    for (const r of pending) {
      const text = String(r.note || '').replace(`(${tomTat(existing.items)})`, () => `(${tomTat(items)})`)
      if (text !== r.note) await db.collection('reminders').updateOne({ _id: r._id }, { $set: { note: text } })
    }
  }

  if (changes.length) {
    await ghiNhatKyHoatDong(db, {
      customerId,
      orderId: existing._id,
      type: 'Đơn hàng',
      note: `Sửa sản phẩm đơn ${existing.orderCode} - ${changes.join('; ')}`,
      userId: req.user.id
    })
  }
  reply.redirect('/orders')
})

// [Công dụng] Xác nhận đơn: đánh dấu confirmed, tự tạo lịch chăm sóc sau bán (7 ngày, 1 tháng) và lịch Đang dùng/Tái mua, ghi lịch sử.
fastify.get('/orders/confirm/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  //1. Tìm đơn hàng và kiểm tra quyền
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
    // kiểm tra quyền bằng hàm coQuyenThaoTacBanGhi
  if (!coQuyenThaoTacBanGhi(req, order)) return reply.status(403).send('❌ Bạn không có quyền thao tác trên đơn hàng này')
  //2.Kiểm tra trạng thái
  if (order.status !== 'open') return reply.redirect('/orders')
  //3.Cập nhật trạng thái đơn
  await fastify.mongo.db.collection('orders').updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status: 'confirmed', confirmedAt: new Date(), updatedAt: new Date() } }
  )
  //4. Tự tạo lịch chăm sóc sau bán hàng (7 ngày, 1 tháng) cho nhân viên phụ trách khách.
  //Mảng ghi lại nhãn các lịch vừa tạo thành công
  let followupLabels = []
  if (order.customerId) {   //4.1 điều kiện Chỉ tạo lịch khi đơn có gắn khách. Đơn không có khách thì không có ai để chăm sóc.
    // 4.2 Xác định người nhận lịch nhắc
    try {
      const db = fastify.mongo.db
      const owner = await xacDinhNguoiPhuTrach(db, order.customerId, req.user.id)
      //4.3 Tạo chuỗi tóm tắt sản phẩm,Chuỗi này đưa vào nội dung nhắc để nhân viên biết khách đã mua gì.
      const itemSummary = (order.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
      //4.4 Duyệt qua danh sách lịch chăm sóc được cấu hình trong LICH_CHAM_SOC_SAU_BAN.
      for (const f of LICH_CHAM_SOC_SAU_BAN) {
        //4.5 tạo lịch nhắc tự động.
        const created = await taoNhacLichTuDong(db, {
          autoKey: `after-sales:${order._id}:${f.days}d`,
          customerId: order.customerId,
          dueDate: congNgayTuHomNay(f.days),
          note: `Chăm sóc sau bán hàng (${f.label}) - đơn ${order.orderCode} (${itemSummary}): ${f.prompt}.`,
          assignedTo: owner,
          source: 'after-sales',
          orderId: order._id
        })
        // 4.6. Nếu tạo được lịch:Thêm nhãn lịch vào mảng followupLabels.
        if (created) followupLabels.push(f.label)
      }
    //4.7. Xử lý lỗi tạo lịch
    } catch (err) {
      fastify.log.error(err)
    }
  }

  // 6. Tạo luôn các lịch "Đang dùng" (3/6/12 tháng) và "Tái mua" (18 tháng) cho đơn vừa xác nhận
  await sinhNhacVongDoiKhachHang()
  //7. Ghi lịch sử xác nhận
  await ghiNhatKyHoatDong(fastify.mongo.db, {
    customerId: order.customerId,
    orderId: order._id,
    type: 'Đơn hàng',
    note: followupLabels.length
      ? `Xác nhận đơn ${order.orderCode}. Đã tự tạo lịch chăm sóc sau bán hàng: ${followupLabels.join(', ')}.`
      : `Xác nhận đơn ${order.orderCode}.`,
    userId: req.user.id
  })
  //8 . trả về giao diện đơn hàng
  reply.redirect('/orders')
})

// [Công dụng] Xóa đơn (chỉ Admin): hoàn kho nếu đơn còn đang xử lý, xóa lịch nhắc tự động chờ thực hiện, ghi log để chống che giấu doanh thu.
fastify.get('/orders/delete/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => { //Kiểm tra quyền Admin
  //1. Tìm đơn hàng
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  //2. Hoàn kho nếu đơn còn đang xử lý
  if (order && order.status === 'open') {
    await dieuChinhTonKho(order.items, 1)
  }
  //3. Xóa đơn hàng
  await fastify.mongo.db.collection('orders').deleteOne({ _id: new ObjectId(req.params.id) })
  //Xóa lịch nhắc tự động đang chờ
  if (order) {
    // Đơn đã xóa thì không còn lý do nhắc chăm sóc sau bán hàng cho đơn đó
    await fastify.mongo.db.collection('reminders').deleteMany({
      orderId: order._id, auto: true, status: 'Chờ thực hiện'
    })
    //Ghi lịch sử xóa đơn
    await ghiNhatKyHoatDong(fastify.mongo.db, {
      customerId: order.customerId,
      orderId: order._id,
      type: 'Đơn hàng',
      note: `Đã XÓA đơn ${order.orderCode} (bởi quản trị viên).`,
      userId: req.user.id
    })
  }
  // 4. trả về giao diện đơn hàng
  reply.redirect('/orders')
})
