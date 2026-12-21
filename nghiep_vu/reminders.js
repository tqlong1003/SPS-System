// ============Nhắc lịch chăm sóc: tạo nhắc tự động (bảo hành, vòng đời, rời bỏ, sinh nhật) và đếm việc hôm nay.==========
//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { GOI_Y_DANG_DUNG, GOI_Y_NGUY_CO_ROI_BO, GOI_Y_TAI_MUA, LICH_CHAM_SOC_DANG_DUNG, SO_NGAY_BU_LICH_VONG_DOI, SO_NGAY_NGUY_CO_ROI_BO, SO_NGAY_NHAC_BAO_HANH_SAP_HET, SO_THANG_TAI_MUA, TRANG_THAI_NHAC_LICH } = require('../cau_hinh/constants')
const { boLocPhamVi } = require('./access')
const { chuanHoaObjectId, chuyenChuoiNgayCucBo, congNgayTuHomNay, congThangCucBo, dinhDangNgay, laSinhNhatThangNay, soNgayConLai, trangThaiBaoHanhThucTe } = require('../tien_ich/helpers')


//======= HÀM  LÕI: TẠO LỊNH NHẮC TỰ ĐỘNG có khóa chống trùng (autoKey): không sinh lịch trùng, và lịch đã bị xóa thì không tự tạo lại.
//Khóa được ghi vào collection"auto_reminder_keys" (dùng _id làm khóa duy nhất) TRƯỚC khi tạo reminder
// hàm bất đồng bộ async nhận vào 2 thành phần : db: kết nối csdl , các thông tin cần thiết để tạo lịch nhắc
async function taoNhacLichTuDong(db, { autoKey, customerId, dueDate, note, assignedTo, source, orderId, warrantyId }) {
  const cid = chuanHoaObjectId(customerId) //1, Chuyển ID khách hàng về dạng ObjectId hợp lệ.
  if (!cid || !autoKey || !dueDate) return false  //2,Nếu thiếu ID khách hàng, khóa autoKey hoặc ngày nhắc thì trả về false, không tạo lịch.
  //3, Tạo khóa chống trùng
  try {
    // 3,1 :Hệ thống tạo một bản ghi trong collection auto_reminder_keys.
    //trong đó _id: Khóa định danh duy nhất của lịch nhắc, createdAt: Thời điểm tạo khóa.
    await db.collection('auto_reminder_keys').insertOne({ _id: autoKey, createdAt: new Date() })
  } catch (err) {
    // 4. MongoDB mặc định đảm bảo _id là duy nhất.Nếu khóa đã tồn tại, MongoDB trả về lỗi 11000
    if (err && err.code === 11000) return false // 5. Hàm trả về false và không tạo lịch nhắc mới.
    throw err
  }

  try {
    //6. Tạo lịch nhắc trong collection reminders
    await db.collection('reminders').insertOne({
      customerId: cid,
      dueDate,
      note: note || '', //Nếu không có nội dung note, hệ thống mặc định lưu chuỗi rỗng.
      status: TRANG_THAI_NHAC_LICH[0],  //Lấy trạng thái đầu tiên trong mảng TRANG_THAI_NHAC_LICH làm trạng thái mặc định.
      assignedTo: chuanHoaObjectId(assignedTo), //Chuyển ID nhân viên về kiểu ObjectId phù hợp với MongoDB.
      createdBy: null, // do hệ thống tạo
      auto: true,
      source,
      autoKey,
      orderId: orderId ? chuanHoaObjectId(orderId) : null,  //Nếu có ID đơn hàng thì chuẩn hóa thành ObjectId, nếu không có thì lưu null.
      warrantyId: warrantyId ? chuanHoaObjectId(warrantyId) : null,
      createdAt: new Date()
    })
    return true
    //7. Xử lý khi tạo lịch nhắc thất bại
  } catch (err) {
    //Hệ thống tìm khóa tương ứng trong auto_reminder_keys.
    //Tạo reminder lỗi -> gỡ khóa để lần sau còn tạo lại được
    await db.collection('auto_reminder_keys').deleteOne({ _id: autoKey }).catch(() => {})
    throw err
  }
}


// Quét phiếu bảo hành sắp hết hạn và tự tạo lịch nhắc cho nhân viên phụ trách khách.
// nếu sau này gia hạn / sửa ngày hết hạn thì phiếu đó được nhắc lại theo hạn mới.
// Nội dung lịch nhắc bảo hành, số ngày còn lại luôn tính theo ngày hôm nay
function ghiChuBaoHanhSapHet(w) {
  const days = soNgayConLai(w.expiryDate)
  const when = days === null ? '' : days > 0 ? `còn ${days} ngày` : days === 0 ? 'hôm nay' : `đã qua ${-days} ngày`
  return `Bảo hành ${w.warrantyCode} (${w.productName}) hết hạn ngày ${dinhDangNgay(w.expiryDate)}${when ? ` (${when})` : ''} - liên hệ khách kiểm tra máy / giới thiệu dịch vụ.`
}


//Hàm quét
// chống quét dồn
let lanQuetBaoHanhCuoi = 0  

async function sinhNhacBaoHanhSapHet({ force = false } = {}) {
  try {
    // Nếu vừa quét dưới 60 giây và không chống quét dồn thì bỏ qua, trả 0.
    if (!force && Date.now() - lanQuetBaoHanhCuoi < 60 * 1000) return 0
    lanQuetBaoHanhCuoi = Date.now()
    const db = fastify.mongo.db
    const today = chuyenChuoiNgayCucBo(new Date())
    const limit = congNgayTuHomNay(SO_NGAY_NHAC_BAO_HANH_SAP_HET)

    // Lịch nhắc bảo hành chưa làm: gỡ nếu phiếu đã bị xóa / đã xử lý xong / đã đổi ngày hết hạn; còn lại thì cập nhật số ngày còn lại theo hôm nay
    const stale = await db.collection('reminders').find({ source: 'warranty-expiry', status: TRANG_THAI_NHAC_LICH[0] }).toArray()
    if (stale.length) {
      const ws = await db.collection('warranties').find({ _id: { $in: stale.map(r => r.warrantyId).filter(Boolean) } }).toArray()
      const wById = new Map(ws.map(w => [String(w._id), w]))
      for (const r of stale) {
        const w = r.warrantyId ? wById.get(String(r.warrantyId)) : null
        const valid = w && w.status !== 'Đã bảo hành xong' && r.autoKey === `warranty-expiry:${w._id}:${w.expiryDate}`
        if (!valid) {
          await db.collection('reminders').deleteOne({ _id: r._id })
        } else {
          const note = ghiChuBaoHanhSapHet(w)
          if (note !== r.note) await db.collection('reminders').updateOne({ _id: r._id }, { $set: { note } })
        }
      }
    }

    // expiryDate lưu dạng chuỗi yyyy-mm-dd nên so sánh chuỗi cho kết quả đúng thứ tự thời gian
    const warranties = await db.collection('warranties')
      .find({ expiryDate: { $gte: today, $lte: limit }, customerId: { $ne: null } })
      .toArray()
    if (!warranties.length) return 0

    const customers = await db.collection('customers')
      .find({ _id: { $in: warranties.map(w => w.customerId) } })
      .toArray()
    const customerById = new Map(customers.map(c => [c._id.toString(), c]))

    let created = 0
    for (const w of warranties) {
      if (trangThaiBaoHanhThucTe(w) !== 'Còn bảo hành') continue
      const customer = customerById.get(w.customerId.toString())
      if (!customer) continue

      const ok = await taoNhacLichTuDong(db, {
        autoKey: `warranty-expiry:${w._id}:${w.expiryDate}`,
        customerId: w.customerId,
        dueDate: today,
        note: ghiChuBaoHanhSapHet(w),
        // Ưu tiên người đang phụ trách khách hiện tại (tránh nhắc nhầm nhân viên cũ)
        assignedTo: customer.assignedTo || w.assignedTo,
        source: 'warranty-expiry',
        orderId: w.orderId,
        warrantyId: w._id
      })
      if (ok) created++
    }

    if (created) console.log(`Đã tự tạo ${created} lịch nhắc bảo hành sắp hết hạn`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Quét đơn đã xác nhận để tạo lịch 'Đang dùng' (3/6/12 tháng) và 'Tái mua' (từ tháng 18), chỉ với đơn có thiết bị.
// 1 .Khởi tạo dữ liệu và thời gian
async function sinhNhacVongDoiKhachHang() {
  try {
    const db = fastify.mongo.db
    const earliest = congNgayTuHomNay(-SO_NGAY_BU_LICH_VONG_DOI) //earliest: Tính ngày giới hạn để xác định những lịch nhắc nào cần được tạo.
    //2. Tìm kiếm các đơn hàng hợp lệ
    const cutoff = new Date()
    cutoff.setMonth(cutoff.getMonth() - (SO_THANG_TAI_MUA + 2))
    const orders = await db.collection('orders')
      .find({ status: 'confirmed', confirmedAt: { $gte: cutoff }, customerId: { $ne: null } })
      .toArray()
    if (!orders.length) return 0
    //3. Lấy danh sách ID sản phẩm và khách hàng
    const productIds = [...new Set(orders.flatMap(o => (o.items || []).map(i => i.productId).filter(Boolean).map(String)))]
      .map(id => chuanHoaObjectId(id)).filter(Boolean)
    const [products, customers] = await Promise.all([
      productIds.length ? db.collection('products').find({ _id: { $in: productIds } }).toArray() : [],
      db.collection('customers').find({ _id: { $in: [...new Set(orders.map(o => String(o.customerId)))].map(id => chuanHoaObjectId(id)).filter(Boolean) } }).toArray()
    ])

    //4. Tạo Map để tra cứu dữ liệu nhanh
    const productById = new Map(products.map(p => [p._id.toString(), p]))
    const customerById = new Map(customers.map(c => [c._id.toString(), c]))
    const trongKhoangThoiGian = due => due >= earliest
    //5 Duyệt qua từng đơn hàng
    let created = 0
    for (const order of orders) {
      const customer = customerById.get(String(order.customerId))
      if (!customer) continue
      const hasDevice = (order.items || []).some(i => {
        const p = i.productId ? productById.get(String(i.productId)) : null
        return p && p.category && p.category !== 'Phụ kiện'
      })
      if (!hasDevice) continue
      //6. Chuẩn bị thông tin chăm sóc khách hàng
      const itemSummary = (order.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ') //Tạo nội dung tóm tắt sản phẩm trong đơn hàng.
      const owner = customer.assignedTo || order.assignedTo  //Xác định nhân viên phụ trách khách hàng.
      const base = order.confirmedAt //Lấy ngày xác nhận đơn hàng làm mốc tính thời gian chăm sóc.
      //7. Tạo lịch nhắc chăm sóc khách hàng đang sử dụng
      for (const f of LICH_CHAM_SOC_DANG_DUNG) {
        const due = congThangCucBo(base, f.months) //congThangCucBo() dùng để tính ngày đến hạn dựa trên ngày xác nhận đơn hàng.
        if (!trongKhoangThoiGian(due)) continue
        // 8.  thực hiện tạo lịch nhắc "đang dùng" tự động.
        const ok = await taoNhacLichTuDong(db, {
          autoKey: `using:${order._id}:${f.months}m`,
          customerId: order.customerId,
          dueDate: due,
          note: `Chăm sóc định kỳ (${f.label} sau mua) - đơn ${order.orderCode} (${itemSummary}): ${GOI_Y_DANG_DUNG}.`,
          assignedTo: owner, source: 'using', orderId: order._id
        })
        if (ok) created++
      }
      //9. Tạo lịch nhắc "tái mua" tự động
      const rebuyDue = congThangCucBo(base, SO_THANG_TAI_MUA)
      if (trongKhoangThoiGian(rebuyDue)) {
        const ok = await taoNhacLichTuDong(db, {
          autoKey: `rebuy:${order._id}`,
          customerId: order.customerId,
          dueDate: rebuyDue,
          note: `Khách đã dùng máy từ đơn ${order.orderCode} (${itemSummary}) được ${SO_THANG_TAI_MUA} tháng: ${GOI_Y_TAI_MUA}.`,
          assignedTo: owner, source: 'rebuy', orderId: order._id
        })
        if (ok) created++
      }
    }
    //10. Kết thúc và xử lý lỗi
    if (created) console.log(`Đã tự tạo ${created} lịch nhắc chăm sóc theo giai đoạn (đang dùng / tái mua)`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Tìm khách đã mua nhưng 90 ngày không mua/không tương tác -> tạo lịch 'Nguy cơ rời bỏ'; khách hoạt động lại thì gỡ lịch cũ chưa xử lý.
//1. Khởi tạo dữ liệu và thời gian
async function sinhNhacNguyCoRoiBo() {
  try {
    const db = fastify.mongo.db
    const today = chuyenChuoiNgayCucBo(new Date())
    const threshold = congNgayTuHomNay(-SO_NGAY_NGUY_CO_ROI_BO) //Tính ngày cách hiện tại 90 ngày.
    //2.Truy vấn dữ liệu đơn hàng, lịch sử tương tác và khách hàng
    const [lastOrderRows, lastContactRows, customers] = await Promise.all([
      //Truy vấn thứ nhất: Tìm ngày mua hàng gần nhất
      db.collection('orders').aggregate([
        { $group: { _id: '$customerId', last: { $max: { $ifNull: ['$confirmedAt', '$createdAt'] } } } }
      ]).toArray(),

      //Truy vấn thứ hai: Tìm lần tương tác gần nhất
          //$match: Lọc các bản ghi thỏa mãn điều kiện.
          //$nin: Loại bỏ các giá trị nằm trong danh sách chỉ định.
      db.collection('activities').aggregate([
        //$match: Lọc các bản ghi thỏa mãn điều kiện.
        //$nin: Loại bỏ các giá trị nằm trong danh sách chỉ định.
        { $match: { type: { $nin: ['Đơn hàng', 'Thông báo', 'Bàn giao khách hàng'] } } },

        //Hệ thống gom hoạt động theo khách hàng và lấy thời gian tương tác gần nhất.
        { $group: { _id: '$customerId', last: { $max: '$createdAt' } } }
      ]).toArray(),

      //Truy vấn thứ ba: Lấy toàn bộ khách hàng,Mục đích là lấy danh sách khách hàng để kiểm tra từng người.
      db.collection('customers').find({}).toArray()
    ])
    // 3. Tạo Map lưu ngày mua và ngày tương tác gần nhất
    const lastOrder = new Map(lastOrderRows.filter(r => r._id).map(r => [r._id.toString(), r.last])) //lastOrder: Lưu ngày mua hàng gần nhất theo ID khách hàng.
    const lastContact = new Map(lastContactRows.filter(r => r._id).map(r => [r._id.toString(), r.last]))// Lưu ngày tương tác gần nhất theo ID khách hàng.
    //4. Duyệt qua từng khách hàng
    const currentKeyByCustomer = new Map()
    let created = 0
    for (const customer of customers) {
      const id = customer._id.toString()
      if (!lastOrder.has(id)) continue // chưa từng mua -> không phải "rời bỏ"
      //5. Xác định lần hoạt động gần nhất
      const times = [lastOrder.get(id), lastContact.get(id)].filter(Boolean).map(t => new Date(t).getTime())
      const lastTouchDate = chuyenChuoiNgayCucBo(new Date(Math.max(...times)))
      //6. Tạo khóa định danh cho lịch nhắc
      const autoKey = `churn-risk:${id}:${lastTouchDate}`
      currentKeyByCustomer.set(id, autoKey)
      //7. Kiểm tra khách hàng có hoạt động trong 90 ngày gần đây không
      if (lastTouchDate > threshold) continue // còn hoạt động trong 90 ngày gần đây
      //8. Tính số ngày khách hàng không hoạt động
      const idleDays = Math.round((new Date(today).getTime() - new Date(lastTouchDate).getTime()) / 86400000)  //Số mili giây trong một ngày.
      //9. Tạo lịch nhắc nguy cơ rời bỏ
      const ok = await taoNhacLichTuDong(db, {
        autoKey,
        customerId: customer._id,
        dueDate: today,
        note: `Khách ${idleDays} ngày chưa mua hàng / chưa có liên hệ (gần nhất ${dinhDangNgay(lastTouchDate)}) - nguy cơ rời bỏ: ${GOI_Y_NGUY_CO_ROI_BO}.`,
        assignedTo: customer.assignedTo,
        source: 'churn-risk'
      })
      if (ok) created++
    }

    //10. Gỡ lịch "nguy cơ rời bỏ" đang chờ mà khách đã có đơn / tương tác mới sau đó
    const pending = await db.collection('reminders').find({ source: 'churn-risk', status: TRANG_THAI_NHAC_LICH[0] }).toArray()
    for (const r of pending) {
      const current = currentKeyByCustomer.get(String(r.customerId))
      if (current && current !== r.autoKey) {
        await db.collection('reminders').deleteOne({ _id: r._id })
      }
    }
    //11. Kết thúc hàm và xử lý lỗi
    if (created) console.log(`Đã tự tạo ${created} lịch nhắc khách có nguy cơ rời bỏ`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// ---------- LỊCH NHẮC SINH NHẬT KHÁCH HÀNG (TỰ ĐỘNG) ----------
//Tính toán và xây dựng dữ liệu lịch nhắc sinh nhật.
//1. Kiểm tra thông tin khách hàng
function taoDuLieuNhacSinhNhat(customer) {
  //customer: Thông tin khách hàng truyền vào.
  //!customer: Kiểm tra khách hàng có tồn tại không.
  //!customer.birthDate: Kiểm tra khách hàng có ngày sinh không.
  //laSinhNhatThangNay(): Kiểm tra sinh nhật khách hàng có thuộc tháng hiện tại không.
  if (!customer || !customer.birthDate || !laSinhNhatThangNay(customer.birthDate)) return null
  //2. Phân tích ngày sinh
  const parts = String(customer.birthDate).split('-').map(Number)
  const hasYear = parts.length === 3  //hasYear: Xác định ngày sinh có chứa năm hay không.
  const month = hasYear ? parts[1] : parts[0] //- month: Lấy tháng sinh.
  const rawDay = hasYear ? parts[2] : parts[1]  //rawDay: Lấy ngày sinh.
  if (!month || !rawDay) return null
  //3. Tính ngày sinh nhật trong năm hiện tại
  const now = new Date() //new Date(): Lấy thời gian hiện tại.
  const year = now.getFullYear()  //getFullYear(): Lấy năm hiện tại.
  // Math.min(): Chọn ngày nhỏ hơn giữa ngày sinh thực tế và số ngày tối đa của tháng.
  const day = Math.min(rawDay, new Date(year, month, 0).getDate()) //new Date(year, month, 0).getDate(): Lấy số ngày tối đa của tháng tương ứng.
  //4. Chuẩn hóa ngày sinh và xác định sinh nhật đã qua hay chưa
  const mm = String(month).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  const birthdayStr = `${year}-${mm}-${dd}`
  const today = chuyenChuoiNgayCucBo(now)
  const passed = birthdayStr < today //passed: Kiểm tra sinh nhật đã qua hay chưa.
  //5. Tính tuổi khách hàng
  const age = hasYear && parts[0] ? year - parts[0] : null
  //6. Xây dựng nội dung nhắc sinh nhật
  const note = `🎂 Sinh nhật khách hàng ${customer.name || ''} ngày ${dd}/${mm}` +
    `${age ? ` (tròn ${age} tuổi)` : ''}${passed ? ' - đã qua ngày sinh nhật, hãy chúc mừng muộn' : ''}` +
    ' - gọi/nhắn Zalo chúc mừng, gửi ưu đãi sinh nhật.'
  //7. Trả về dữ liệu lịch nhắc
  return {
    autoKey: `birthday:${customer._id}:${year}-${mm}`,
    dueDate: passed ? today : birthdayStr,
    note
  }
}


// Tạo lịch nhắc sinh nhật cho 1 khách (dùng cơ chế chống trùng).
async function taoNhacSinhNhat(db, customer) {
  //1.Gọi taoDuLieuNhacSinhNhat(customer) để tính toán dữ liệu.
  const data = taoDuLieuNhacSinhNhat(customer)
  if (!data) return false //Nếu không có dữ liệu hợp lệ thì trả về false.
  //2. Nếu hợp lệ thì gọi taoNhacLichTuDong() để lưu lịch nhắc vào MongoDB.
  return taoNhacLichTuDong(db, {
    autoKey: data.autoKey,
    customerId: customer._id,
    dueDate: data.dueDate,
    note: data.note,
    assignedTo: customer.assignedTo,
    source: 'birthday'
  })
}


// Quét toàn bộ khách có sinh nhật tháng này và tạo các lịch nhắc còn thiếu.
async function sinhNhacSinhNhat() {
  try {
    //1. Lấy danh sách khách hàng có ngày sinh
    const db = fastify.mongo.db
    const customers = await db.collection('customers')
      .find({ birthDate: { $exists: true, $nin: ['', null] } })
      .toArray()
    //2. Duyệt từng khách hàng và tạo lịch nhắc
    let created = 0
    for (const customer of customers) {
      if (!laSinhNhatThangNay(customer.birthDate)) continue  //laSinhNhatThangNay(): Kiểm tra sinh nhật trong tháng.continue: Nếu không đúng tháng thì bỏ qua.
      //taoNhacSinhNhat(): Tạo lịch nhắc cho khách hàng.
      if (await taoNhacSinhNhat(db, customer)) created++
    }
    //3. Kết thúc và xử lý lỗi
    if (created) console.log(`Đã tự tạo ${created} lịch nhắc sinh nhật khách hàng`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}


// Đồng bộ lịch nhắc sinh nhật của 1 khách ngay sau khi thêm/sửa (đổi ngày sinh hoặc người phụ trách), không chờ lần quét định kỳ.
async function dongBoNhacSinhNhatKhachHang(customerId) {
  try {
    //1. Tìm khách hàng theo ID
    const db = fastify.mongo.db
    const cid = chuanHoaObjectId(customerId)  
    const customer = cid ? await db.collection('customers').findOne({ _id: cid }) : null 
    if (!customer) return
    //2. Kiểm tra dữ liệu sinh nhật
    const data = taoDuLieuNhacSinhNhat(customer)
    if (data) {
      //3. Thử tạo lịch nhắc mới
      const created = await taoNhacSinhNhat(db, customer)
      if (!created) {
        // Lịch đã có -> chỉ cập nhật nếu còn "Chờ thực hiện" (đổi ngày sinh / đổi nhân viên phụ trách)
        await db.collection('reminders').updateMany(
          { autoKey: data.autoKey, status: TRANG_THAI_NHAC_LICH[0] },
          { $set: { dueDate: data.dueDate, note: data.note, assignedTo: customer.assignedTo || null } }
        )
      }
    } else {
      // Ngày sinh không còn rơi vào tháng này (hoặc đã xóa) -> gỡ lịch nhắc sinh nhật đang chờ
      const now = new Date()
      const prefix = `birthday:${customer._id}:${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      const del = await db.collection('reminders').deleteMany({ autoKey: prefix, status: TRANG_THAI_NHAC_LICH[0] })
      if (del.deletedCount) await db.collection('auto_reminder_keys').deleteOne({ _id: prefix })
    }
  } catch (err) {
    fastify.log.error(err)
  }
}


// ---- Nhắc lịch theo khoảng thời gian: hôm nay / tuần này / tháng này ----
// dueDate lưu dạng chuỗi "YYYY-MM-DD" nên so sánh chuỗi là đúng thứ tự thời gian.
//  - Hôm nay: việc có ngày hẹn đúng hôm nay.  - Quá hạn: việc chưa làm có ngày hẹn trước hôm nay (chỉ có ở tab "Chờ thực hiện").
//  - due: hôm nay + quá hạn, dùng cho huy hiệu trên menu (tổng số việc nhân viên cần làm ngay).
//  - Tuần này: từ thứ Hai đến Chủ nhật của tuần hiện tại.  - Tháng này: từ ngày 1 đến ngày cuối tháng.
// [Công dụng] Tính khoảng ngày hôm nay / quá hạn / tuần này / tháng này để lọc nhắc lịch (dueDate là chuỗi yyyy-mm-dd nên so sánh chuỗi đúng thứ tự).
function khoangThoiGianNhacLich() {
  const now = new Date()
  const today = chuyenChuoiNgayCucBo(now)
  const mondayOffset = (now.getDay() + 6) % 7
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset)
  const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + 6)
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  return {
    today,
    overdue: { $lt: today },
    due: { $lte: today },
    week: { $gte: chuyenChuoiNgayCucBo(weekStart), $lte: chuyenChuoiNgayCucBo(weekEnd) },
    month: { $gte: chuyenChuoiNgayCucBo(monthStart), $lte: chuyenChuoiNgayCucBo(monthEnd) }
  }
}


// Số việc chăm sóc cần làm ngay (hôm nay + quá hạn) của người đang đăng nhập -> huy hiệu trên menu
// [Công dụng] Đếm việc chăm sóc cần làm ngay (hôm nay + quá hạn) để hiện huy hiệu trên menu.
async function demNhacLichHomNay(req) {
  try {
    return await fastify.mongo.db.collection('reminders').countDocuments({
      ...boLocPhamVi(req, 'assignedTo'),
      status: 'Chờ thực hiện',
      dueDate: khoangThoiGianNhacLich().due
    })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  demNhacLichHomNay,
  dongBoNhacSinhNhatKhachHang,
  khoangThoiGianNhacLich,
  sinhNhacBaoHanhSapHet,
  sinhNhacNguyCoRoiBo,
  sinhNhacSinhNhat,
  sinhNhacVongDoiKhachHang,
  taoNhacLichTuDong
}
