const path = require('node:path')
const fs = require('node:fs')
const crypto = require('node:crypto')
const fastify = require('fastify')({ logger: true })
const bcrypt = require('bcrypt')
const { ObjectId } = require('mongodb')

// ================= PLUGINS =================
// Đọc dữ liệu form HTML (urlencoded) gửi lên và đưa vào req.body.
fastify.register(require('@fastify/formbody'))

// Đọc/ghi cookie - dùng để lưu token đăng nhập (JWT) trên trình duyệt.
fastify.register(require('@fastify/cookie'))

// Nhận file upload (dùng cho nhập sản phẩm từ Excel), giới hạn 5MB / 1 file.
fastify.register(require('@fastify/multipart'), { limits: { fileSize: 5 * 1024 * 1024, files: 1 } })
const { parseProductsWorkbook, buildProductTemplate } = require('./product_import')

// Ký và kiểm tra token JWT để xác thực người dùng đã đăng nhập.
fastify.register(require('@fastify/jwt'), {
  secret: 'secret123'
})

// Kết nối cơ sở dữ liệu MongoDB (database 'company'), truy cập qua fastify.mongo.db.
fastify.register(require('@fastify/mongodb'), {
  url: 'mongodb://127.0.0.1:27017/company'
})

// Cấu hình render giao diện bằng template Pug (thư mục views).
fastify.register(require('@fastify/view'), {
  engine: { pug: require('pug') },
  root: path.join(__dirname, 'views')
})

// Phục vụ file tĩnh (CSS, JS, ảnh) trong thư mục public qua đường dẫn /public/.
fastify.register(require('@fastify/static'), {
  root: path.join(__dirname, 'public'),
  prefix: '/public/'
})

// ================= HẰNG SỐ NGHIỆP VỤ =================
//Các danh sách hằng số cho ô chọn (dropdown) trên form: hãng, danh mục, loại hàng, loại hoạt động chăm sóc; LOW_STOCK_THRESHOLD là ngưỡng cảnh báo sắp hết hàng.
const PRODUCT_BRANDS = ['Apple', 'Samsung', 'Xiaomi', 'Oppo', 'Vivo', 'Realme', 'Nokia', 'Khác']
const PRODUCT_CATEGORIES = ['Điện thoại', 'Máy tính bảng', 'Đồng hồ thông minh', 'Phụ kiện']
const PRODUCT_TYPES = ['Mới 100% (chính hãng)', 'Like new', 'Cũ đã qua sử dụng', 'Hàng trưng bày']
const ACTIVITY_TYPES = ['Gọi điện tư vấn', 'Nhắn tin/Zalo', 'Gặp trực tiếp', 'Hỗ trợ bảo hành', 'Khác']
const LOW_STOCK_THRESHOLD = 5

//Hai trạng thái của một lịch nhắc chăm sóc khách: 'Chờ thực hiện' và 'Đã hoàn thành'.
const REMINDER_STATUSES = ['Chờ thực hiện', 'Đã hoàn thành']


// Cấu hình lịch chăm sóc sau bán hàng tự động (7 ngày, 1 tháng) tính từ ngày xác nhận đơn 
const AFTER_SALES_FOLLOWUPS = [
  { days: 7, label: '7 ngày', prompt: 'hỏi khách dùng máy có ổn không, cần hỗ trợ cài đặt gì không' },
  { days: 30, label: '1 tháng', prompt: 'hỏi mức độ hài lòng, nhắc phụ kiện / quyền lợi bảo hành' }
]

// Cấu hình quét bảo hành sắp hết hạn: nhắc khi còn <= 30 ngày, quét lại mỗi 6 giờ.
const WARRANTY_EXPIRY_REMIND_DAYS = 30
// Chu kỳ quét bảo hành sắp hết hạn (ngoài lần quét khi khởi động server)
const AUTO_REMINDER_SCAN_INTERVAL_MS = 6 * 60 * 60 * 1000

// Cấu hình lịch chăm sóc theo giai đoạn vòng đời( tự động): Đang dùng (3/6/12 tháng), Tái mua (từ tháng 18), Nguy cơ rời bỏ (90 ngày không mua/không liên hệ).
const USING_FOLLOWUPS = [
  { months: 3, label: '3 tháng' },
  { months: 6, label: '6 tháng' },
  { months: 12, label: '1 năm' }
]
// Gợi ý nội dung nhắc nhở cho nhân viên khi tạo lịch chăm sóc theo giai đoạn vòng đời
const USING_PROMPT = 'hỏi thăm tình trạng sử dụng, gợi ý phụ kiện phù hợp, nhắc vệ sinh / kiểm tra máy định kỳ'
const REBUY_AFTER_MONTHS = 18
const REBUY_WINDOW_END_MONTHS = 24
const REBUY_PROMPT = 'gợi ý đổi máy mới, giới thiệu chương trình thu cũ đổi mới'
const CHURN_RISK_DAYS = 90
const CHURN_RISK_PROMPT = 'gọi hỏi thăm khách, gửi ưu đãi để khuyến khích quay lại mua'
// Lịch theo mốc tháng được tạo NGAY (hiện đủ các mốc tương lai trong danh sách). Với đơn cũ đã qua mốc:vẫn bù nếu mốc mới qua trong N ngày gần đây, quá lâu thì bỏ (tránh tạo hàng loạt lịch quá hạn của đơn cũ)
const LIFECYCLE_CATCHUP_DAYS = 14

//  Nhãn + màu hiển thị từng giai đoạn chăm sóc ở trang Nhắc lịch (theo trường source của reminder).
const REMINDER_STAGES = {
  'after-sales': { label: 'Mới mua', bg: '#e8f0fe', color: '#1a73e8' },
  'using': { label: 'Đang dùng', bg: '#e6f4ea', color: '#137333' },
  'warranty-expiry': { label: 'Bảo hành', bg: '#fef7e0', color: '#b06000' },
  'churn-risk': { label: 'Nguy cơ rời bỏ', bg: '#fce8e6', color: '#c5221f' },
  'rebuy': { label: 'Tái mua', bg: '#f3e8fd', color: '#7b1fa2' }
}

// Hằng số của hồ sơ nhân sự: chỉ có 1 chức vụ duy nhất 'Nhân viên' và danh sách giới tính.
const EMPLOYEE_POSITION = 'Nhân viên'
const EMPLOYEE_GENDERS = ['Nam', 'Nữ', 'Khác']

// Vai trò tài khoản: STAFF_ROLES = nội bộ cửa hàng (admin, user); ALL_ROLES = thêm khách hàng.
const STAFF_ROLES = ['admin', 'user']            // nội bộ cửa hàng
const ALL_ROLES = ['admin', 'user', 'customer']  // thêm khách hàng

// ================= HELPERS =================

// Thoát các ký tự đặc biệt của regex để tìm kiếm theo từ khóa người dùng gõ không bị lỗi/injection.
function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

// Tạo regex 'chứa từ khóa' (không phân biệt hoa/thường) dùng cho ô tìm kiếm; từ khóa rỗng trả null.
function buildContainsRegex(keyword) {
  const trimmed = String(keyword || '').trim()
  if (!trimmed) return null
  return new RegExp(escapeRegex(trimmed), 'i')
}


// Chuyển chuỗi/đối tượng bất kỳ thành ObjectId hợp lệ của MongoDB, không hợp lệ trả null.
function normalizeObjectId(value) {
  if (!value) return null
  if (value instanceof ObjectId) return value
  const str = typeof value === 'object' && value.value ? value.value : value
  return ObjectId.isValid(str) ? new ObjectId(str) : null
}


// Luôn trả về mảng, kể cả khi form chỉ gửi 1 giá trị (ví dụ nhiều dòng sản phẩm trong đơn hàng).
function toArrayField(value) {
  if (value === undefined || value === null || value === '') return []
  return Array.isArray(value) ? value : [value]
}

//  Định dạng ngày hiển thị kiểu Việt Nam (dd/mm/yyyy); rỗng thì hiện 'Chưa cập nhật'.
function formatDate(value) {
  if (!value) return 'Chưa cập nhật'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleDateString('vi-VN')
}

// Đổi ngày sang yyyy-mm-dd để gán cho thuộc tính value của <input type='date'>.
function toDateInputValue(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}

// Tính số ngày từ hôm nay đến một ngày (âm = đã qua) - dùng cho bảo hành, nhắc lịch quá hạn.
function daysUntil(dateValue) {
  if (!dateValue) return null
  const target = new Date(dateValue)
  if (Number.isNaN(target.getTime())) return null
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diffMs = target.getTime() - startOfToday.getTime()
  return Math.round(diffMs / (1000 * 60 * 60 * 24))
}

// Tính trạng thái bảo hành THỰC TẾ từ ngày hết hạn (Còn bảo hành / Hết hạn / Đã bảo hành xong), không tin trường status nhập tay.
function warrantyEffectiveStatus(w) {
  if (w.status === 'Đã bảo hành xong') return 'Đã bảo hành xong'
  const days = daysUntil(w.expiryDate)
  if (days !== null && days < 0) return 'Hết hạn'
  return 'Còn bảo hành'
}

//  Tính thâm niên (ví dụ '2 năm 3 tháng') từ ngày vào làm của nhân viên.
function formatSeniority(dateValue) {
  if (!dateValue) return ''
  const start = new Date(dateValue)
  if (Number.isNaN(start.getTime())) return ''
  const now = new Date()
  let months = (now.getFullYear() - start.getFullYear()) * 12 + (now.getMonth() - start.getMonth())
  if (now.getDate() < start.getDate()) months -= 1
  if (months < 0) return ''
  const years = Math.floor(months / 12)
  const restMonths = months % 12
  if (years === 0 && restMonths === 0) return 'dưới 1 tháng'
  return [years ? `${years} năm` : '', restMonths ? `${restMonths} tháng` : ''].filter(Boolean).join(' ')
}

// Kiểm tra ngày sinh có rơi vào tháng hiện tại không - dùng để nhắc/chúc mừng sinh nhật khách.
function isBirthdayThisMonth(birthDate) {
  if (!birthDate) return false
  const parts = String(birthDate).split('-')
  const month = parts.length === 3 ? Number(parts[1]) : Number(parts[0])
  if (!month) return false
  return month === (new Date().getMonth() + 1)
}

// Cộng thêm N tháng vào một ngày (yyyy-mm-dd) - dùng để tính ngày hết hạn bảo hành.
function addMonths(dateStr, months) {
  const d = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date()
  if (Number.isNaN(d.getTime())) return ''
  return addMonthsLocal(d, Number(months || 0))
}

//  Định dạng yyyy-mm-dd theo GIỜ ĐỊA PHƯƠNG (toISOString dùng UTC nên ở VN trước 7h sáng sẽ lệch 1 ngày).
function toLocalDateString(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

// [Công dụng] Trả về ngày (yyyy-mm-dd) sau hôm nay N ngày - dùng để đặt ngày hẹn cho lịch nhắc.
function addDaysFromToday(days) {
  const d = new Date()
  d.setDate(d.getDate() + Number(days || 0))
  return toLocalDateString(d)
}

// Kiểm tra ngày sinh hợp lệ: đúng định dạng, là ngày có thật, không ở tương lai, từ năm 1900.
function isValidBirthDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  if (!m) return false
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return false
  return y >= 1900 && dt.getTime() <= Date.now()
}

//  Đổi vd:'2000-05-17' thành '17/05/2000' để hiển thị (không qua Date để khỏi lệch múi giờ).
function formatBirthDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

//  Tính tuổi chính xác từ ngày sinh yyyy-mm-dd.
function ageFromBirthDate(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  if (!m) return null
  const now = new Date()
  let age = now.getFullYear() - Number(m[1])
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) age--
  return age
}

//Lấy giá trị thực của 1 field, kể cả khi request là multipart (field đến dạng { value, ... }).
function fieldValue(field) {
  if (field === undefined || field === null) return ''
  return typeof field === 'object' && 'value' in field ? field.value : field
}

// Đọc & chuẩn hóa thông tin sản phẩm từ form (dùng chung cho thêm / sửa).
// Chỉ gồm: mã SP, tên SP, hãng, danh mục, tồn kho + chi tiết (loại hàng, bảo hành, màu).
function parseProductFields(body) {
  const text = key => String(fieldValue(body[key])).trim()
  const warrantyRaw = text('warrantyMonths')

  return {
    sku: text('sku'),
    name: text('name'),
    brand: text('brand') || 'Khác',
    category: text('category') || 'Điện thoại',
    stockQty: Number(text('stockQty')) || 0,
    // --- Chi tiết sản phẩm ---
    productType: text('productType') || PRODUCT_TYPES[0],
    warrantyMonths: warrantyRaw === '' ? 12 : (Number(warrantyRaw) || 0),
    color: text('color')
  }
}

//  Bộ lọc phân quyền dữ liệu: admin thấy tất cả, nhân viên chỉ thấy bản ghi được giao cho mình (assignedTo).
function scopeFilter(req, field = 'assignedTo') {
  if (req.user.role === 'admin') return {}
  return { [field]: normalizeObjectId(req.user.id) }
}

// Kiểm tra quyền thao tác trên đơn hàng/phiếu bảo hành: admin luôn được, nhân viên chỉ trên bản ghi gán cho chính mình.
function canActOnRecord(req, record) {
  if (!record) return false
  if (req.user.role === 'admin') return true
  return record.assignedTo && record.assignedTo.toString() === String(req.user.id)
}

// Kiểm tra quyền truy cập khách hàng: khách chưa phân công ai cũng xem được, khách đã gán nhân viên khác thì bị chặn.
function canAccessCustomer(req, customer) {
  if (req.user.role === 'admin') return true
  return !customer.assignedTo || customer.assignedTo.toString() === String(req.user.id)
}

// Lấy danh sách nhân viên mà người này đang là nhân viên chăm sóc PHỤ (để thấy khách của họ).
async function getCoveredStaffIds(db, staffId) {
  const id = normalizeObjectId(staffId)
  if (!id) return []
  const list = await db.collection('users').find({ backupStaffId: id, role: { $in: STAFF_ROLES } }, { projection: { _id: 1 } }).toArray()
  return list.map(u => u._id)
}

// Kiểm tra nhân viên phụ hợp lệ (tài khoản nội bộ, khác chính nhân viên chuyên quản), trả ObjectId hoặc null.
async function resolveBackupStaff(db, rawId, primaryId) {
  const id = normalizeObjectId(rawId)
  if (!id) return null
  if (primaryId && String(primaryId) === String(id)) return null
  const account = await db.collection('users').findOne({ _id: id, role: { $in: STAFF_ROLES } })
  return account ? account._id : null
}

// Cộng/trừ tồn kho theo danh sách sản phẩm của đơn hàng (sign = 1 hoàn kho, -1 trừ kho).
async function adjustStock(items, sign) {
  if (!items || !items.length) return
  const productsCol = fastify.mongo.db.collection('products')
  for (const item of items) {
    if (!item.productId) continue
    await productsCol.updateOne(
      { _id: item.productId },
      { $inc: { stockQty: sign * Number(item.quantity || 0) } }
    )
  }
}

//  Giữ chỗ (trừ) tồn kho NGUYÊN TỬ: chỉ trừ khi đủ hàng, tránh kho âm khi 2 nhân viên chốt đơn cùng lúc; lỗi thì hoàn lại.
async function reserveStock(items) {
  const productsCol = fastify.mongo.db.collection('products')
  const reserved = []
  for (const item of items) {
    const result = await productsCol.updateOne(
      { _id: item.productId, stockQty: { $gte: item.quantity } },
      { $inc: { stockQty: -item.quantity } }
    )
    if (result.modifiedCount === 0) {
      await adjustStock(reserved, 1)
      return { ok: false, failedItem: item }
    }
    reserved.push(item)
  }
  return { ok: true }
}

// Xác định người sở hữu đơn/phiếu bảo hành: phải là nhân viên phụ trách khách đó, không phải người vừa bấm tạo.
async function resolveOwner(db, customerId, fallbackUserId) {
  if (customerId) {
    const customer = await db.collection('customers').findOne({ _id: normalizeObjectId(customerId) })
    if (customer && customer.assignedTo) return customer.assignedTo
  }
  return normalizeObjectId(fallbackUserId)
}

//  Ghi lịch sử chăm sóc khách hàng (activities) - mọi mốc quan trọng đều để lại dấu vết trên hồ sơ khách.
async function logActivity(db, { customerId, type, note, orderId, userId }) {
  if (!customerId) return
  await db.collection('activities').insertOne({
    customerId: normalizeObjectId(customerId),
    orderId: orderId ? normalizeObjectId(orderId) : null,
    type,
    note: note || '',
    createdBy: userId ? normalizeObjectId(userId) : null,
    createdAt: new Date()
  })
}

// Tạo lịch nhắc TỰ ĐỘNG có khóa chống trùng (autoKey): không sinh lịch trùng, và lịch đã bị xóa thì không tự tạo lại.
//Khóa được ghi vào collection"auto_reminder_keys" (dùng _id làm khóa duy nhất) TRƯỚC khi tạo reminder
async function createAutoReminder(db, { autoKey, customerId, dueDate, note, assignedTo, source, orderId, warrantyId }) {
  const cid = normalizeObjectId(customerId)
  if (!cid || !autoKey || !dueDate) return false

  try {
    await db.collection('auto_reminder_keys').insertOne({ _id: autoKey, createdAt: new Date() })
  } catch (err) {
    if (err && err.code === 11000) return false // đã tạo trước đó
    throw err
  }

  try {
    await db.collection('reminders').insertOne({
      customerId: cid,
      dueDate,
      note: note || '',
      status: REMINDER_STATUSES[0],
      assignedTo: normalizeObjectId(assignedTo),
      createdBy: null, // do hệ thống tạo
      auto: true,
      source,
      autoKey,
      orderId: orderId ? normalizeObjectId(orderId) : null,
      warrantyId: warrantyId ? normalizeObjectId(warrantyId) : null,
      createdAt: new Date()
    })
    return true
  } catch (err) {
    // Tạo reminder lỗi -> gỡ khóa để lần sau còn tạo lại được
    await db.collection('auto_reminder_keys').deleteOne({ _id: autoKey }).catch(() => {})
    throw err
  }
}

// Quét phiếu bảo hành sắp hết hạn và tự tạo lịch nhắc cho nhân viên phụ trách khách.
// nếu sau này gia hạn / sửa ngày hết hạn thì phiếu đó được nhắc lại theo hạn mới.
async function generateWarrantyExpiryReminders() {
  try {
    const db = fastify.mongo.db
    const today = toLocalDateString(new Date())
    const limit = addDaysFromToday(WARRANTY_EXPIRY_REMIND_DAYS)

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
      if (warrantyEffectiveStatus(w) !== 'Còn bảo hành') continue
      const customer = customerById.get(w.customerId.toString())
      if (!customer) continue

      const days = daysUntil(w.expiryDate)
      const when = days === 0 ? 'hôm nay' : `còn ${days} ngày`
      const ok = await createAutoReminder(db, {
        autoKey: `warranty-expiry:${w._id}:${w.expiryDate}`,
        customerId: w.customerId,
        dueDate: today,
        note: `Bảo hành ${w.warrantyCode} (${w.productName}) hết hạn ngày ${formatDate(w.expiryDate)} (${when}) - liên hệ khách kiểm tra máy / giới thiệu dịch vụ.`,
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

// ---------- LỊCH NHẮC THEO GIAI ĐOẠN: ĐANG DÙNG / TÁI MUA / NGUY CƠ RỜI BỎ (TỰ ĐỘNG) ----------
//Cộng N tháng vào ngày theo giờ địa phương, ngày 31 + 1 tháng rơi vào cuối tháng chứ không tràn sang tháng sau.
function addMonthsLocal(date, months) {
  const d = new Date(date)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  return toLocalDateString(d)
}

// Quét đơn đã xác nhận để tạo lịch 'Đang dùng' (3/6/12 tháng) và 'Tái mua' (từ tháng 18), chỉ với đơn có thiết bị.
async function generateLifecycleReminders() {
  try {
    const db = fastify.mongo.db
    const earliest = addDaysFromToday(-LIFECYCLE_CATCHUP_DAYS)

    const cutoff = new Date()
    cutoff.setMonth(cutoff.getMonth() - (REBUY_AFTER_MONTHS + 2))
    const orders = await db.collection('orders')
      .find({ status: 'confirmed', confirmedAt: { $gte: cutoff }, customerId: { $ne: null } })
      .toArray()
    if (!orders.length) return 0

    const productIds = [...new Set(orders.flatMap(o => (o.items || []).map(i => i.productId).filter(Boolean).map(String)))]
      .map(id => normalizeObjectId(id)).filter(Boolean)
    const [products, customers] = await Promise.all([
      productIds.length ? db.collection('products').find({ _id: { $in: productIds } }).toArray() : [],
      db.collection('customers').find({ _id: { $in: [...new Set(orders.map(o => String(o.customerId)))].map(id => normalizeObjectId(id)).filter(Boolean) } }).toArray()
    ])
    const productById = new Map(products.map(p => [p._id.toString(), p]))
    const customerById = new Map(customers.map(c => [c._id.toString(), c]))
    const inWindow = due => due >= earliest

    let created = 0
    for (const order of orders) {
      const customer = customerById.get(String(order.customerId))
      if (!customer) continue
      const hasDevice = (order.items || []).some(i => {
        const p = i.productId ? productById.get(String(i.productId)) : null
        return p && p.category && p.category !== 'Phụ kiện'
      })
      if (!hasDevice) continue

      const itemSummary = (order.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
      const owner = customer.assignedTo || order.assignedTo
      const base = order.confirmedAt

      for (const f of USING_FOLLOWUPS) {
        const due = addMonthsLocal(base, f.months)
        if (!inWindow(due)) continue
        const ok = await createAutoReminder(db, {
          autoKey: `using:${order._id}:${f.months}m`,
          customerId: order.customerId,
          dueDate: due,
          note: `Chăm sóc định kỳ (${f.label} sau mua) - đơn ${order.orderCode} (${itemSummary}): ${USING_PROMPT}.`,
          assignedTo: owner, source: 'using', orderId: order._id
        })
        if (ok) created++
      }

      const rebuyDue = addMonthsLocal(base, REBUY_AFTER_MONTHS)
      if (inWindow(rebuyDue)) {
        const ok = await createAutoReminder(db, {
          autoKey: `rebuy:${order._id}`,
          customerId: order.customerId,
          dueDate: rebuyDue,
          note: `Khách đã dùng máy từ đơn ${order.orderCode} (${itemSummary}) được ${REBUY_AFTER_MONTHS}-${REBUY_WINDOW_END_MONTHS} tháng: ${REBUY_PROMPT}.`,
          assignedTo: owner, source: 'rebuy', orderId: order._id
        })
        if (ok) created++
      }
    }

    if (created) console.log(`Đã tự tạo ${created} lịch nhắc chăm sóc theo giai đoạn (đang dùng / tái mua)`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Tìm khách đã mua nhưng 90 ngày không mua/không tương tác -> tạo lịch 'Nguy cơ rời bỏ'; khách hoạt động lại thì gỡ lịch cũ chưa xử lý.
async function generateChurnRiskReminders() {
  try {
    const db = fastify.mongo.db
    const today = toLocalDateString(new Date())
    const threshold = addDaysFromToday(-CHURN_RISK_DAYS)

    const [lastOrderRows, lastContactRows, customers] = await Promise.all([
      db.collection('orders').aggregate([
        { $group: { _id: '$customerId', last: { $max: { $ifNull: ['$confirmedAt', '$createdAt'] } } } }
      ]).toArray(),
      db.collection('activities').aggregate([
        { $match: { type: { $nin: ['Đơn hàng', 'Thông báo', 'Bàn giao khách hàng'] } } },
        { $group: { _id: '$customerId', last: { $max: '$createdAt' } } }
      ]).toArray(),
      db.collection('customers').find({}).toArray()
    ])
    const lastOrder = new Map(lastOrderRows.filter(r => r._id).map(r => [r._id.toString(), r.last]))
    const lastContact = new Map(lastContactRows.filter(r => r._id).map(r => [r._id.toString(), r.last]))

    const currentKeyByCustomer = new Map()
    let created = 0
    for (const customer of customers) {
      const id = customer._id.toString()
      if (!lastOrder.has(id)) continue // chưa từng mua -> không phải "rời bỏ"
      const times = [lastOrder.get(id), lastContact.get(id)].filter(Boolean).map(t => new Date(t).getTime())
      const lastTouchDate = toLocalDateString(new Date(Math.max(...times)))
      const autoKey = `churn-risk:${id}:${lastTouchDate}`
      currentKeyByCustomer.set(id, autoKey)
      if (lastTouchDate > threshold) continue // còn hoạt động trong 90 ngày gần đây

      const idleDays = Math.round((new Date(today).getTime() - new Date(lastTouchDate).getTime()) / 86400000)
      const ok = await createAutoReminder(db, {
        autoKey,
        customerId: customer._id,
        dueDate: today,
        note: `Khách ${idleDays} ngày chưa mua hàng / chưa có liên hệ (gần nhất ${formatDate(lastTouchDate)}) - nguy cơ rời bỏ: ${CHURN_RISK_PROMPT}.`,
        assignedTo: customer.assignedTo,
        source: 'churn-risk'
      })
      if (ok) created++
    }

    // Gỡ lịch "nguy cơ rời bỏ" đang chờ mà khách đã có đơn / tương tác mới sau đó
    const pending = await db.collection('reminders').find({ source: 'churn-risk', status: REMINDER_STATUSES[0] }).toArray()
    for (const r of pending) {
      const current = currentKeyByCustomer.get(String(r.customerId))
      if (current && current !== r.autoKey) {
        await db.collection('reminders').deleteOne({ _id: r._id })
      }
    }

    if (created) console.log(`Đã tự tạo ${created} lịch nhắc khách có nguy cơ rời bỏ`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// ---------- LỊCH NHẮC SINH NHẬT KHÁCH HÀNG (TỰ ĐỘNG) ----------
// Tạo dữ liệu lịch nhắc sinh nhật (khóa chống trùng, ngày hẹn, nội dung) cho khách có sinh nhật trong tháng.
//Ngày hẹn = đúng ngày sinh nhật trong tháng này;nếu ngày sinh nhật đã qua thì hẹn hôm nay (chúc mừng muộn). Người nhận nhắc = nhân viên phụ trách khách.
function buildBirthdayReminderData(customer) {
  if (!customer || !customer.birthDate || !isBirthdayThisMonth(customer.birthDate)) return null
  const parts = String(customer.birthDate).split('-').map(Number)
  const hasYear = parts.length === 3
  const month = hasYear ? parts[1] : parts[0]
  const rawDay = hasYear ? parts[2] : parts[1]
  if (!month || !rawDay) return null

  const now = new Date()
  const year = now.getFullYear()
  const day = Math.min(rawDay, new Date(year, month, 0).getDate()) // 29/02 -> 28/02 ở năm không nhuận
  const mm = String(month).padStart(2, '0')
  const dd = String(day).padStart(2, '0')
  const birthdayStr = `${year}-${mm}-${dd}`
  const today = toLocalDateString(now)
  const passed = birthdayStr < today
  const age = hasYear && parts[0] ? year - parts[0] : null

  const note = `🎂 Sinh nhật khách hàng ${customer.name || ''} ngày ${dd}/${mm}` +
    `${age ? ` (tròn ${age} tuổi)` : ''}${passed ? ' - đã qua ngày sinh nhật, hãy chúc mừng muộn' : ''}` +
    ' - gọi/nhắn Zalo chúc mừng, gửi ưu đãi sinh nhật.'

  return {
    autoKey: `birthday:${customer._id}:${year}-${mm}`,
    dueDate: passed ? today : birthdayStr,
    note
  }
}

// [Công dụng] Tạo lịch nhắc sinh nhật cho 1 khách (dùng cơ chế chống trùng).
async function createBirthdayReminder(db, customer) {
  const data = buildBirthdayReminderData(customer)
  if (!data) return false
  return createAutoReminder(db, {
    autoKey: data.autoKey,
    customerId: customer._id,
    dueDate: data.dueDate,
    note: data.note,
    assignedTo: customer.assignedTo,
    source: 'birthday'
  })
}

// Quét toàn bộ khách có sinh nhật tháng này và tạo các lịch nhắc còn thiếu.
async function generateBirthdayReminders() {
  try {
    const db = fastify.mongo.db
    const customers = await db.collection('customers')
      .find({ birthDate: { $exists: true, $nin: ['', null] } })
      .toArray()

    let created = 0
    for (const customer of customers) {
      if (!isBirthdayThisMonth(customer.birthDate)) continue
      if (await createBirthdayReminder(db, customer)) created++
    }
    if (created) console.log(`Đã tự tạo ${created} lịch nhắc sinh nhật khách hàng`)
    return created
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Đồng bộ lịch nhắc sinh nhật của 1 khách ngay sau khi thêm/sửa (đổi ngày sinh hoặc người phụ trách), không chờ lần quét định kỳ.
async function syncCustomerBirthdayReminder(customerId) {
  try {
    const db = fastify.mongo.db
    const cid = normalizeObjectId(customerId)
    const customer = cid ? await db.collection('customers').findOne({ _id: cid }) : null
    if (!customer) return

    const data = buildBirthdayReminderData(customer)
    if (data) {
      const created = await createBirthdayReminder(db, customer)
      if (!created) {
        // Lịch đã có -> chỉ cập nhật nếu còn "Chờ thực hiện" (đổi ngày sinh / đổi nhân viên phụ trách)
        await db.collection('reminders').updateMany(
          { autoKey: data.autoKey, status: REMINDER_STATUSES[0] },
          { $set: { dueDate: data.dueDate, note: data.note, assignedTo: customer.assignedTo || null } }
        )
      }
    } else {
      // Ngày sinh không còn rơi vào tháng này (hoặc đã xóa) -> gỡ lịch nhắc sinh nhật đang chờ
      const now = new Date()
      const prefix = `birthday:${customer._id}:${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
      const del = await db.collection('reminders').deleteMany({ autoKey: prefix, status: REMINDER_STATUSES[0] })
      if (del.deletedCount) await db.collection('auto_reminder_keys').deleteOne({ _id: prefix })
    }
  } catch (err) {
    fastify.log.error(err)
  }
}

// Tự động khởi tạo hồ sơ nhân viên khi cấp tài khoản đăng nhập cho Nhân viên (role = 'user').Thông tin ban đầu có thể chưa đầy đủ (chỉ có tên, SĐT) - admin sẽ vào mục "Nhân viên" để bổ sung/sửa thêm sau (năm sinh, giới tính, chức vụ chi tiết, ...).
// [Công dụng] Tự tạo hồ sơ nhân sự khi cấp tài khoản nhân viên, liên kết 2 chiều users.employeeId <-> employees.userId.để tránh tạo trùng.
async function createEmployeeForUserAccount(accountId, { name, phone, email, birthDate, address }) {
  const employeeResult = await fastify.mongo.db.collection('employees').insertOne({
    employeeCode: `NV-${Date.now().toString().slice(-6)}`,
    name: name || 'Chưa cập nhật',
    birthDate: birthDate || '',
    birthYear: birthDate ? Number(String(birthDate).slice(0, 4)) : null,
    gender: 'Nam',
    phone: phone || '',
    email: email || '',
    position: EMPLOYEE_POSITION,
    startDate: new Date().toISOString().slice(0, 10),
    address: address || '',
    note: 'Hồ sơ được tạo tự động khi cấp tài khoản đăng nhập - vui lòng bổ sung thêm thông tin.',
    userId: accountId,
    createdAt: new Date()
  })

  await fastify.mongo.db.collection('users').updateOne(
    { _id: accountId },
    { $set: { employeeId: employeeResult.insertedId } }
  )

  return employeeResult.insertedId
}


// [Công dụng] Chạy khi khởi động: đồng bộ chức vụ về chức vụ duy nhất 'Nhân viên'.
async function migrateEmployeePositions() {
  try {
    const result = await fastify.mongo.db.collection('employees').updateMany(
      { position: { $ne: EMPLOYEE_POSITION } },
      { $set: { position: EMPLOYEE_POSITION } }
    )
    if (result.modifiedCount) {
      console.log(`Đã chuẩn hóa chức vụ "${EMPLOYEE_POSITION}" cho ${result.modifiedCount} hồ sơ nhân viên`)
    }
  } catch (err) {
    fastify.log.error(err)
  }
}

// ================= HELPERS CHO KHÁCH HÀNG (CỔNG KHÁCH HÀNG) =================
// Lấy hồ sơ khách hàng gắn với tài khoản customer đang đăng nhập (cổng khách hàng).
async function getMyCustomer(req) {
  const userId = normalizeObjectId(req.user.id)
  if (!userId) return null
  return fastify.mongo.db.collection('customers').findOne({ userId })
}

// Rút gọn đơn hàng cho khách xem - chỉ trả trường cần thiết, không lộ ghi chú nội bộ/nhân viên phụ trách.
function orderForCustomerView(o) {
  return {
    orderCode: o.orderCode,
    status: o.status,
    itemSummary: (o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', '),
    createdAtText: formatDate(o.createdAt)
  }
}

// Rút gọn phiếu bảo hành cho khách xem, kèm trạng thái thực tế và số ngày còn lại.
function warrantyForCustomerView(w) {
  const effectiveStatus = warrantyEffectiveStatus(w)
  return {
    warrantyCode: w.warrantyCode,
    productName: w.productName,
    purchaseDate: w.purchaseDate,
    expiryDate: w.expiryDate,
    warrantyMonths: w.warrantyMonths,
    effectiveStatus,
    daysLeft: effectiveStatus === 'Còn bảo hành' ? daysUntil(w.expiryDate) : null
  }
}

// Tổng hợp dữ liệu trang chủ của khách: số đơn, bảo hành còn hạn/sắp hết hạn, đơn gần đây.
async function buildCustomerPortalData(req) {
  const db = fastify.mongo.db
  const customer = await getMyCustomer(req)
  if (!customer) return { user: req.user, customer: null, stats: null, recentOrders: [] }

  const [orders, warranties] = await Promise.all([
    db.collection('orders').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray(),
    db.collection('warranties').find({ customerId: customer._id }).toArray()
  ])

  const warrantyViews = warranties.map(warrantyForCustomerView)
  const activeWarranties = warrantyViews.filter(w => w.effectiveStatus === 'Còn bảo hành')
  const expiringWarranties = activeWarranties
    .filter(w => w.daysLeft !== null && w.daysLeft >= 0 && w.daysLeft <= 30)
    .sort((a, b) => a.daysLeft - b.daysLeft)

  return {
    user: req.user,
    customer,
    isBirthdayMonth: isBirthdayThisMonth(customer.birthDate),
    stats: {
      orderCount: orders.length,
      openOrderCount: orders.filter(o => o.status === 'open').length,
      activeWarrantyCount: activeWarranties.length,
      expiringWarranties
    },
    recentOrders: orders.slice(0, 5).map(orderForCustomerView)
  }
}

// Lấy 1 số thông tin nhân viên đang chăm sóc khách (tên, mã NV, SĐT, email) để hiện ở sidebar của khách.
async function getSupportStaff(userId) {
  try {
    const db = fastify.mongo.db
    const id = normalizeObjectId(userId)
    if (!id) return null

    const customer = await db.collection('customers').findOne({ userId: id }, { projection: { assignedTo: 1 } })
    const staffId = customer ? normalizeObjectId(customer.assignedTo) : null
    if (!staffId) return null

    const account = await db.collection('users').findOne({ _id: staffId, role: { $in: STAFF_ROLES } })
    if (!account) return null
    const employee = await db.collection('employees').findOne({ userId: account._id })

    return {
      name: (employee && employee.name) || account.name || account.username,
      // Admin phụ trách thì không có hồ sơ nhân viên -> không có mã NV
      employeeCode: (employee && employee.employeeCode) || '',
      phone: (employee && employee.phone) || account.phone || '',
      email: (employee && employee.email) || ''
    }
  } catch (err) {
    fastify.log.error(err)
    return null // lỗi truy vấn không được làm hỏng cả trang
  }
}

// sidebar.pug được include ở mọi trang nên cần biến "supportStaff" ở mọi view của khách hàng.
// Thay vì sửa từng route, bọc reply.view: khi view có user.role = 'customer' thì tự nạp supportStaff vào dữ liệu render (view nào tự truyền supportStaff thì giữ nguyên).
//Hook bọc reply.view: tự nạp các biến dùng chung cho mọi trang (huy hiệu thông báo chưa đọc, yêu cầu bàn giao chờ duyệt, cảnh báo thiếu nhân viên phụ, việc hôm nay, trạng thái tạm vắng...) nên không phải sửa từng route.
fastify.addHook('onRequest', async (req, reply) => {
  const originalView = reply.view
  if (typeof originalView !== 'function') return

  reply.view = async function (template, data, opts) {
    let ctx = data || {}
    if (ctx.user && ctx.user.role === 'customer') {
      const extra = {}
      if (ctx.supportStaff === undefined) extra.supportStaff = await getSupportStaff(ctx.user.id)
      // Số thông báo chưa đọc -> hiện huy hiệu trên menu (view nào tự truyền thì giữ nguyên)
      if (ctx.unreadAnnouncementCount === undefined) extra.unreadAnnouncementCount = await getUnreadAnnouncementCount(ctx.user.id)
      ctx = { ...ctx, ...extra }
    }
    // Admin: số yêu cầu bàn giao đang chờ duyệt -> huy hiệu trên menu "Bàn giao KH"
    if (ctx.user && ctx.user.role === 'admin' && ctx.pendingHandoverCount === undefined) {
      ctx = { ...ctx, pendingHandoverCount: await countPendingHandovers() }
    }
    // Admin: danh sách nhân viên chưa có chăm sóc phụ -> cảnh báo đỏ ở menu, trang tổng quan và danh sách tài khoản
    if (ctx.user && ctx.user.role === 'admin' && ctx.noBackupStaff === undefined) {
      ctx = { ...ctx, noBackupStaff: await getStaffWithoutBackup() }
    }
    if (ctx.user && ctx.user.role === 'admin' && ctx.unassignedCustomerCount === undefined) {
      ctx = { ...ctx, unassignedCustomerCount: await countUnassignedCustomers() }
    }
    if (ctx.user && ctx.user.role === 'admin' && ctx.pendingReassignCount === undefined) {
      ctx = { ...ctx, pendingReassignCount: await countPendingReassign() }
    }
    // Nhân viên / admin: biết mình đang "tạm vắng" để hiện nút "Tôi đã đi làm lại" ở menu
    if (ctx.user && ctx.user.role !== 'customer' && ctx.myAvailability === undefined) {
      ctx = { ...ctx, myAvailability: await getMyAvailability(ctx.user.id) }
    }
    if (ctx.user && ctx.user.role !== 'customer' && ctx.todayReminderCount === undefined) {
      ctx = { ...ctx, todayReminderCount: await countTodayReminders(req) }
    }
    return originalView.call(this, template, ctx, opts)
  }
})

// ================= MIDDLEWARES =================
//  Middleware xác thực: đọc token từ cookie, hợp lệ thì gán req.user, sai/hết hạn thì chuyển về /login.
async function auth(req, reply) {
  try {
    const token = req.cookies.token
    req.user = fastify.jwt.verify(token)
  } catch (err) {
    return reply.redirect('/login')
  }
}

//  Middleware chỉ cho Admin đi tiếp, người khác nhận lỗi 403.
function isAdmin(req, reply, done) {
  if (req.user.role !== 'admin') {
    return reply.status(403).send('❌ Bạn không có quyền thực hiện hành động này')
  }
  done()
}


// Middleware chặn tài khoản KHÁCH HÀNG khỏi các chức năng nội bộ (khách, đơn, bảo hành...).
function staffOnly(req, reply, done) {
  if (req.user.role === 'customer') {
    return reply.status(403).send('❌ Tài khoản khách hàng không có quyền truy cập chức năng này')
  }
  done()
}

// Chỉ tài khoản KHÁCH HÀNG mới vào được cổng khách hàng (/my/...)
// Middleware chỉ cho tài khoản KHÁCH HÀNG vào cổng khách hàng (/my/...).
function customerOnly(req, reply, done) {
  if (req.user.role !== 'customer') {
    return reply.status(403).send('❌ Chức năng này dành cho tài khoản khách hàng')
  }
  done()
}

//  Tổ hợp middleware dùng nhiều nhất: đã đăng nhập + không phải khách hàng (dùng: { preHandler: staff }).
const staff = [auth, staffOnly]

// ================= TRANG GỐC =================
// Trang gốc: chuyển hướng sang trang đăng nhập.
fastify.get('/', async (req, reply) => {
  reply.redirect('/login')
})

// ================= ĐĂNG NHẬP / ĐĂNG XUẤT =================
// Hiển thị form đăng nhập.
fastify.get('/login', async (req, reply) => {
  return reply.view('login.pug')
})

// Xử lý đăng nhập: so khớp mật khẩu (bcrypt, tự nâng cấp mật khẩu thường lên mã hóa), ký JWT, đặt cookie 24 giờ rồi vào /dashboard.
fastify.post('/login', async (req, reply) => {
  const { username, password } = req.body
  const user = await fastify.mongo.db.collection('users').findOne({ username })

  if (!user) {
    return reply.view('login.pug', { error: 'Tài khoản không tồn tại' })
  }

  const storedPassword = user.password || ''
  const isHashedPassword = typeof storedPassword === 'string' && storedPassword.startsWith('$2')
  const match = isHashedPassword
    ? await bcrypt.compare(password, storedPassword)
    : password === storedPassword

  if (!match) {
    return reply.view('login.pug', { error: 'Mật khẩu không chính xác' })
  }

  if (!isHashedPassword) {
    const hashedPassword = await bcrypt.hash(password, 10)
    await fastify.mongo.db.collection('users').updateOne(
      { _id: user._id },
      { $set: { password: hashedPassword } }
    )
  }

  const token = fastify.jwt.sign({
    id: user._id,
    username: user.username,
    role: user.role,
    name: user.name || user.username
  })

  reply.setCookie('token', token, {
    path: '/',
    httpOnly: true,
    maxAge: 3600 * 24
  }).redirect('/dashboard')
})

// [Công dụng] Đăng xuất: xóa cookie token và về trang đăng nhập.
fastify.get('/logout', async (req, reply) => {
  reply.clearCookie('token').redirect('/login')
})

// ================= CẤP TÀI KHOẢN =================
// ADMIN và NHÂN VIÊN đều được cấp tài khoản, nhưng phạm vi khác nhau:
//   - Admin: cấp được cả 2 loại
//       + Nhân viên (role = 'user')      -> tự tạo hồ sơ nhân sự trong "employees"
//       + Khách hàng (role = 'customer') -> liên kết với 1 hồ sơ trong "customers"
//   - Nhân viên (role = 'user'): CHỈ cấp được tài khoản KHÁCH HÀNG, và chỉ cho khách
//       do chính mình phụ trách (assignedTo = mình). Hồ sơ khách mới tạo qua form này
//       tự động gán cho nhân viên đó. Không thể cấp tài khoản Nhân viên/Admin.
//   Với khách hàng: chọn hồ sơ có sẵn (chưa có tài khoản) hoặc để trống để tạo hồ sơ mới.

// [Công dụng] Nạp dữ liệu cho form cấp tài khoản: danh sách nhân viên và khách hàng chưa có tài khoản (nhân viên chỉ thấy khách mình phụ trách).
async function loadRegisterData(req) {
  const db = fastify.mongo.db
  // userId: null khớp cả hồ sơ chưa có trường userId lẫn userId rỗng => khách chưa có tài khoản
  // Nhân viên chỉ thấy khách hàng do mình phụ trách; admin thấy tất cả.
  const linkableFilter = { userId: null, ...scopeFilter(req, 'assignedTo') }
  const [staffList, linkableCustomers] = await Promise.all([
    db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray(),
    db.collection('customers').find(linkableFilter).sort({ name: 1 }).toArray()
  ])
  return { staffList, linkableCustomers }
}

//Hiển thị form cấp tài khoản (admin + nhân viên); có thể mở sẵn cho 1 khách qua ?customerId=.
fastify.get('/register', { preHandler: staff }, async (req, reply) => {
  // Admin + Nhân viên được vào; tài khoản khách hàng bị chặn bởi middleware "staff"

  // register?customerId=... : mở sẵn form cấp tài khoản cho 1 khách hàng có sẵn (nút "Cấp TK" ở danh sách KH)
  const prefillCustomerId = normalizeObjectId(req.query.customerId)

  return reply.view('register.pug', {
    user: req.user,
    error: null,
    form: {},
    prefillCustomerId: prefillCustomerId ? String(prefillCustomerId) : '',
    ...(await loadRegisterData(req))
  })
})

// Cấp tài khoản: admin cấp nhân viên (tự tạo hồ sơ nhân sự) hoặc khách hàng; nhân viên chỉ cấp cho khách mình phụ trách (role bị ép ở server). Cấp khách xong tự tạo lịch nhắc gửi thông tin đăng nhập.
fastify.post('/register', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const isAdminUser = req.user.role === 'admin'
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  const name = String(body.name || '').trim()
  const phone = String(body.phone || '').trim()
  // Thông tin riêng của tài khoản NHÂN VIÊN (tên trường khác với của khách hàng để khỏi trùng tên trong form)
  const staffEmail = String(body.staffEmail || '').trim()
  const staffBirthDate = String(body.staffBirthDate || '').trim()
  const staffAddress = String(body.staffAddress || '').trim()
  // Nhân viên bị ép role = 'customer' ở phía server (không tin dữ liệu từ form)
  const role = isAdminUser ? body.role : 'customer'

  const fail = async message => reply.view('register.pug', {
    user: req.user,
    error: message,
    form: body,
    prefillCustomerId: '',
    ...(await loadRegisterData(req))
  })

  // Chỉ cấp tài khoản Nhân viên hoặc Khách hàng (Admin không cấp qua form này)
  if (role !== 'user' && role !== 'customer') {
    return reply.status(400).send('❌ Vai trò tài khoản không hợp lệ')
  }

  if (username.length < 3) return fail('Tên đăng nhập phải có ít nhất 3 ký tự!')
  if (!phone) return fail('Vui lòng nhập số điện thoại!')
  if (!/^\+?\d{9,12}$/.test(phone.replace(/[\s.\-]/g, ''))) return fail('Số điện thoại không hợp lệ (chỉ gồm 9-12 chữ số)!')
  if (password.length < 6) return fail('Mật khẩu phải có ít nhất 6 ký tự!')
  if (role === 'user') {
    if (!staffEmail) return fail('Vui lòng nhập email nhân viên!')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(staffEmail)) return fail('Email không hợp lệ!')
    if (!staffBirthDate) return fail('Vui lòng nhập ngày sinh nhân viên!')
    if (!isValidBirthDate(staffBirthDate)) return fail('Ngày sinh không hợp lệ (không được ở tương lai)!')
    if (!staffAddress) return fail('Vui lòng nhập nơi ở của nhân viên!')
  }

  const existingUser = await db.collection('users').findOne({ username })
  if (existingUser) return fail('Tên đăng nhập đã tồn tại!')

  // ----- Xác định hồ sơ khách hàng (nếu cấp tài khoản khách hàng) -----
  let linkedCustomer = null
  if (role === 'customer') {
    const linkId = normalizeObjectId(body.customerId)
    if (linkId) {
      linkedCustomer = await db.collection('customers').findOne({ _id: linkId })
      if (!linkedCustomer) return fail('Không tìm thấy hồ sơ khách hàng đã chọn!')
      if (linkedCustomer.userId) return fail('Khách hàng này đã có tài khoản đăng nhập!')
      // Nhân viên chỉ được cấp tài khoản cho khách hàng do chính mình phụ trách
      if (!isAdminUser && !canActOnRecord(req, linkedCustomer)) {
        return reply.status(403).send('❌ Bạn chỉ được cấp tài khoản cho khách hàng do bạn phụ trách')
      }
    } else if (!name) {
      return fail('Vui lòng nhập họ tên khách hàng!')
    }
  } else if (!name) {
    return fail('Vui lòng nhập họ tên nhân viên!')
  }

  const displayName = name || (linkedCustomer && linkedCustomer.name) || username
  const displayPhone = phone || (linkedCustomer && linkedCustomer.phone) || ''
  const hash = await bcrypt.hash(password, 10)

  const userDoc = {
    username,
    password: hash,
    // admin = Quản trị viên | user = Nhân viên | customer = Khách hàng
    role,
    name: displayName,
    phone: displayPhone,
    createdBy: normalizeObjectId(req.user.id),
    createdAt: new Date()
  }

  const { insertedId: accountId } = await db.collection('users').insertOne(userDoc)

  if (role === 'user') {
    // Cấp tài khoản Nhân viên -> tự động khởi tạo hồ sơ nhân viên tương ứng
    await createEmployeeForUserAccount(accountId, { name: displayName, phone: displayPhone, email: staffEmail, birthDate: staffBirthDate, address: staffAddress })
  } else {
    // Cấp tài khoản Khách hàng -> liên kết (hoặc tạo mới) hồ sơ khách hàng
    let customerDocId
    if (linkedCustomer) {
      customerDocId = linkedCustomer._id
      await db.collection('customers').updateOne({ _id: customerDocId }, { $set: { userId: accountId } })
    } else {
      const created = await db.collection('customers').insertOne({
        customerCode: String(body.customerCode || '').trim() || `KH-${Date.now().toString().slice(-6)}`,
        name: displayName,
        phone: displayPhone,
        email: String(body.email || '').trim(),
        address: String(body.address || '').trim(),
        birthDate: body.birthDate || '',
        // Nhân viên tạo hồ sơ mới -> tự phụ trách; admin được chọn người phụ trách
        assignedTo: isAdminUser ? normalizeObjectId(body.assignedTo) : normalizeObjectId(req.user.id),
        note: 'Hồ sơ được tạo tự động khi cấp tài khoản đăng nhập cho khách hàng.',
        userId: accountId,
        createdAt: new Date()
      })
      customerDocId = created.insertedId
    }
    await db.collection('users').updateOne({ _id: accountId }, { $set: { customerId: customerDocId } })
    await syncCustomerBirthdayReminder(customerDocId)

    // Tự tạo lịch nhắc: gửi thông báo thông tin tài khoản cho khách sau khi cấp tài khoản.
    try {
      const owner = await resolveOwner(db, customerDocId, req.user.id)
      await createAutoReminder(db, {
        autoKey: `account-created:${accountId}`,
        customerId: customerDocId,
        dueDate: toLocalDateString(new Date()),
        note: `Gửi thông báo thông tin sau khi tạo tài khoản: liên hệ khách hàng ${displayName} (SĐT ${displayPhone}) để gửi tên đăng nhập "${username}" và hướng dẫn đăng nhập / đổi mật khẩu.`,
        assignedTo: owner,
        source: 'account-created'
      })
    } catch (err) {
      fastify.log.error(err)
    }
  }

  // Admin xem được danh sách tài khoản; nhân viên không vào được /accounts -> về danh sách khách hàng
  reply.redirect(isAdminUser ? '/accounts' : '/customers')
})

// ================= QUẢN LÝ TÀI KHOẢN =================
// ================= DANH SÁCH TÀI KHOẢN (chỉ Admin) =================
// Hiển thị cả 3 loại: Admin, Nhân viên, Khách hàng. Lọc bằng ?role=admin|user|customer

// Danh sách tài khoản (chỉ Admin) theo vai trò, kèm cảnh báo thiếu nhân viên phụ, phụ của nhau, người phụ đang vắng.
fastify.get('/accounts', { preHandler: [auth] }, async (req, reply) => {

  if (req.user.role !== 'admin') {
    return reply.status(403).send(
      '❌ Bạn không có quyền xem danh sách tài khoản'
    )
  }

  //  mặc định hiển thị tab Admin
  const roleFilter = ALL_ROLES.includes(req.query.role) ? req.query.role : 'admin'

  const accounts = await fastify.mongo.db
    .collection('users')
    .find({ role: roleFilter })
    .sort({ name: 1 })
    .toArray()

  const allStaff = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).toArray()
  const nameById = new Map(allStaff.map(a => [a._id.toString(), a.name || a.username]))
  const backupById = new Map(allStaff.map(a => [a._id.toString(), a.backupStaffId ? a.backupStaffId.toString() : '']))
  const awayIds = new Set(allStaff.filter(a => !isStaffAvailable(a)).map(a => a._id.toString()))
  // Tab Khách hàng: nhân viên phụ trách = người đang phụ trách hồ sơ khách gắn với tài khoản (customers.userId)
  const ownerByAccountId = new Map()
  if (roleFilter === 'customer' && accounts.length) {
    const linked = await fastify.mongo.db.collection('customers')
      .find({ userId: { $in: accounts.map(a => a._id) } }, { projection: { userId: 1, assignedTo: 1, pendingReassign: 1 } }).toArray()
    for (const c of linked) {
      const ownerName = c.assignedTo ? (nameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? POOL_NAME : 'Chưa phân công')
      ownerByAccountId.set(c.userId.toString(), ownerName)
    }
  }
  const accountsView = accounts.map(a => ({
    ...a,
    assignedStaffName: roleFilter === 'customer' ? (ownerByAccountId.get(a._id.toString()) || 'Chưa có hồ sơ khách') : '',
    backupStaffName: STAFF_ROLES.includes(a.role) && a.backupStaffId ? (nameById.get(a.backupStaffId.toString()) || 'Chưa rõ') : '',
    // Hai người là phụ của nhau -> khi 1 người nghỉ, người kia cũng không thể thay thế
    mutualBackup: STAFF_ROLES.includes(a.role) && !!a.backupStaffId && backupById.get(a.backupStaffId.toString()) === a._id.toString(),
    availability: STAFF_ROLES.includes(a.role) ? (awayIds.has(a._id.toString()) ? STAFF_AWAY : STAFF_AVAILABLE) : '',
    leaveToText: a.leaveTo ? formatDate(a.leaveTo) : '',
    backupAway: STAFF_ROLES.includes(a.role) && !!a.backupStaffId && awayIds.has(a.backupStaffId.toString()),
    noBackup: a.role === 'user' && (!a.backupStaffId || !nameById.has(a.backupStaffId.toString()) || a.backupStaffId.toString() === a._id.toString()),
    passwordStatus:
      typeof a.password === 'string' &&
      a.password.startsWith('$2')
        ? 'Đã mã hóa'
        : 'Mật khẩu thường'
  }))

  return reply.view('accounts.pug', {
    accounts: accountsView,
    user: req.user,
    roleFilter
  })
})

// ================= SỬA TÀI KHOẢN =================
//  Hiển thị form sửa tài khoản (admin sửa mọi tài khoản, nhân viên chỉ sửa của mình).
fastify.get('/accounts/edit/:id', { preHandler: staff }, async (req, reply) => {

  const accountId = normalizeObjectId(req.params.id)
  const account = accountId
    ? await fastify.mongo.db.collection('users').findOne({ _id: accountId })
    : null

  if (!account) {
    return reply.status(404).send('❌ Không tìm thấy tài khoản')
  }

  if (req.user.role === 'user' && String(account._id) !== String(req.user.id)) {
    return reply.status(403).send('❌ Nhân viên chỉ được sửa tài khoản của chính mình')
  }

  return reply.view('account_edit.pug', await buildAccountEditView(req, account, {}))
})

// Dữ liệu cho form sửa tài khoản: admin chọn nhân viên chăm sóc phụ, kèm cảnh báo nếu hai người là phụ của nhau.
async function buildAccountEditView(req, account, extra) {
  const db = fastify.mongo.db
  const canSetBackup = req.user.role === 'admin' && STAFF_ROLES.includes(account.role)
  const staffList = canSetBackup
    ? await db.collection('users').find({ role: { $in: STAFF_ROLES }, _id: { $ne: account._id } }).sort({ name: 1 }).toArray()
    : []
  let mutualWarning = ''
  if (canSetBackup && account.backupStaffId) {
    const b = await db.collection('users').findOne({ _id: account.backupStaffId })
    if (b && b.backupStaffId && String(b.backupStaffId) === String(account._id)) {
      mutualWarning = `${b.name || b.username} cũng đang là nhân viên phụ của tài khoản này (phụ của nhau). Khi một người nghỉ, người còn lại sẽ không có ai thay thế.`
    }
  }
  return { account, user: req.user, error: null, canSetBackup, staffList, mutualWarning, ...extra }
}


//  Lưu sửa tài khoản (tên, SĐT, nhân viên phụ - chỉ admin), đồng bộ tên/SĐT sang hồ sơ khách nếu là tài khoản khách.
fastify.post('/accounts/edit/:id', { preHandler: staff }, async (req, reply) => {

  const { name, phone } = req.body

  const accountId = normalizeObjectId(req.params.id)
  const account = accountId
    ? await fastify.mongo.db.collection('users').findOne({ _id: accountId })
    : null

  if (!account) {
    return reply.status(404).send('❌ Không tìm thấy tài khoản')
  }

  if (req.user.role === 'user' && String(account._id) !== String(req.user.id)) {
    return reply.status(403).send('❌ Nhân viên chỉ được sửa tài khoản của chính mình')
  }

  // Thông tin được phép sửa (vai trò không đổi được qua form)
  const updateData = {
    name: name || account.name,
    phone: phone || ''
  }

  // Chỉ admin đặt nhân viên chăm sóc phụ (1 người cho TẤT CẢ khách của tài khoản này)
  if (req.user.role === 'admin' && STAFF_ROLES.includes(account.role)) {
    const backupId = await resolveBackupStaff(fastify.mongo.db, req.body.backupStaffId, account._id)
    updateData.backupStaffId = backupId
  }

  await fastify.mongo.db
    .collection('users')
    .updateOne({ _id: accountId }, { $set: updateData })

  // Tài khoản khách hàng: đồng bộ tên / SĐT sang hồ sơ khách hàng liên kết
  if (account.role === 'customer') {
    await fastify.mongo.db
      .collection('customers')
      .updateOne(
        { userId: accountId },
        { $set: { name: updateData.name, phone: updateData.phone } }
      )
  }

  // Nhân viên tự sửa tài khoản của mình không vào được /accounts (chỉ Admin) -> quay về hồ sơ
  reply.redirect(req.user.role === 'admin' ? '/accounts' : '/profile')
})

// ================= XÓA TÀI KHOẢN =================
// CHỈ ADMIN ĐƯỢC XÓA

//  Xóa tài khoản (chỉ Admin): bàn giao khách của nhân viên bị xóa cho người phụ, giữ lại hồ sơ khách nếu xóa tài khoản khách.
fastify.get('/accounts/delete/:id', { preHandler: [auth] }, async (req, reply) => {

  if (req.user.role !== 'admin') {
    return reply.status(403).send(
      '❌ Chỉ Admin mới có quyền xóa tài khoản'
    )
  }

  if (req.params.id === String(req.user.id)) {
    return reply.status(400).send(
      '❌ Không thể tự xóa tài khoản đang đăng nhập'
    )
  }

  const accountId = normalizeObjectId(req.params.id)
  if (!accountId) {
    return reply.status(400).send('❌ Mã tài khoản không hợp lệ')
  }

  const removedAccount = await fastify.mongo.db.collection('users').findOne({ _id: accountId })

  await fastify.mongo.db
    .collection('users')
    .deleteOne({ _id: accountId })

  // Nhân viên bị xóa (nghỉ hẳn) -> khách họ chuyên quản chuyển cho nhân viên chăm sóc phụ (ghi lịch sử bàn giao);
  // khách chưa có nhân viên phụ thì về "chưa phân công".
  if (removedAccount && STAFF_ROLES.includes(removedAccount.role)) {
    await handoverOnAccountRemoval(fastify.mongo.db, removedAccount, req.user)
  }

  // Tài khoản khách hàng bị xóa -> GIỮ hồ sơ khách hàng (đơn hàng, bảo hành...), chỉ gỡ liên kết
  await fastify.mongo.db
    .collection('customers')
    .updateMany(
      { userId: accountId },
      { $unset: { userId: '' } }
    )

  reply.redirect('/accounts')
})

// ================= QUẢN LÝ NHÂN VIÊN (HỒ SƠ NHÂN SỰ) =================
//  Danh sách hồ sơ nhân sự (chỉ Admin) để kiểm soát số lượng nhân viên.
// Hỗ trợ tìm kiếm ?keyword= theo mã NV, họ tên, SĐT, email, địa chỉ, giới tính, chức vụ.
fastify.get('/employees', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim().slice(0, 100)
  const searchRegex = buildContainsRegex(searchKeyword)
  const filter = {}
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

  const employeesCol = fastify.mongo.db.collection('employees')
  const [employees, totalCount] = await Promise.all([
    employeesCol.find(filter).sort({ createdAt: -1 }).toArray(),
    employeesCol.countDocuments({}) // tổng toàn bộ nhân viên, không phụ thuộc từ khóa
  ])

  const employeesView = employees.map(e => ({
    ...e,
    birthText: e.birthDate ? formatBirthDate(e.birthDate) : (e.birthYear ? String(e.birthYear) : '')
  }))

  return reply.view('employees.pug', {
    employees: employeesView,
    user: req.user,
    totalCount,
    searchKeyword,
    resultCount: employeesView.length
  })
})

//  Chi tiết nhân viên: hồ sơ, tuổi, thâm niên và tài khoản đăng nhập liên kết.
fastify.get('/employees/detail/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const employeeId = normalizeObjectId(req.params.id)
  const employee = employeeId
    ? await fastify.mongo.db.collection('employees').findOne({ _id: employeeId })
    : null
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')

  const accountId = normalizeObjectId(employee.userId)

  const usersCol = fastify.mongo.db.collection('users')
  const accountById = accountId ? await usersCol.findOne({ _id: accountId }) : null
  // Dự phòng: hồ sơ cũ có thể thiếu userId -> tra ngược qua users.employeeId
  const account = accountById || await usersCol.findOne({ employeeId: employee._id })

  const startDateText = employee.startDate ? formatDate(employee.startDate) : ''
  const seniority = formatSeniority(employee.startDate)

  const info = {
    // Có ngày sinh đầy đủ thì hiện dd/mm/yyyy + tuổi chính xác; hồ sơ cũ chỉ có năm sinh thì hiện năm sinh
    birthYearText: employee.birthDate && ageFromBirthDate(employee.birthDate) !== null
      ? `${formatBirthDate(employee.birthDate)} (${ageFromBirthDate(employee.birthDate)} tuổi)`
      : (employee.birthYear ? `${employee.birthYear} (${new Date().getFullYear() - Number(employee.birthYear)} tuổi)` : ''),
    startDateText: startDateText && seniority ? `${startDateText} (thâm niên ${seniority})` : startDateText,
    createdAtText: employee.createdAt ? new Date(employee.createdAt).toLocaleString('vi-VN') : '',
    accountRoleText: account ? (account.role === 'admin' ? 'Quản trị viên' : 'Nhân viên') : '',
    accountCreatedAtText: account && account.createdAt ? new Date(account.createdAt).toLocaleString('vi-VN') : ''
  }

  return reply.view('employee_detail.pug', { employee, account, info, user: req.user })
})

// [Công dụng] Hiển thị form sửa hồ sơ nhân viên.
fastify.get('/employees/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')

  return reply.view('employee_edit.pug', {
    employee,
    user: req.user,
    genders: EMPLOYEE_GENDERS
  })
})

// [Công dụng] Lưu sửa hồ sơ nhân viên (kiểm tra ngày sinh; chức vụ luôn cố định 'Nhân viên').
fastify.post('/employees/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {}
  const name = fieldValue(body.name)
  const birthDate = String(fieldValue(body.birthDate) || '').trim()
  const gender = fieldValue(body.gender)
  const phone = fieldValue(body.phone)
  const email = fieldValue(body.email)
  const startDate = fieldValue(body.startDate)
  const address = fieldValue(body.address)
  const note = fieldValue(body.note)

  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  if (birthDate && !isValidBirthDate(birthDate)) return reply.status(400).send('❌ Ngày sinh không hợp lệ (không được ở tương lai)')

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
        position: EMPLOYEE_POSITION,
        startDate: startDate || '',
        address: address || '',
        note: note || ''
      }
    }
  )

  reply.redirect('/employees')
})

// [Công dụng] Xóa hồ sơ nhân sự.
fastify.get('/employees/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  await fastify.mongo.db.collection('employees').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/employees')
})

// ================= DASHBOARD =================
// [Công dụng] Trang tổng quan: khách có trang chủ riêng; nhân viên/admin thấy số khách, đơn đang xử lý, bảo hành sắp hết hạn, hàng sắp hết, số nhân viên.
fastify.get('/dashboard', { preHandler: [auth] }, async (req, reply) => {
  // Khách hàng có trang chủ riêng (không thấy số liệu nội bộ của cửa hàng)
  if (req.user.role === 'customer') {
    return reply.view('portal_home.pug', await buildCustomerPortalData(req))
  }

  const ownerScope = scopeFilter(req, 'assignedTo')

  const db = fastify.mongo.db
  const [customerCount, openOrderCount, warranties, productCount, lowStockProducts, employeeCount] = await Promise.all([
    db.collection('customers').countDocuments(ownerScope),
    db.collection('orders').countDocuments({ ...ownerScope, status: 'open' }),
    db.collection('warranties').find(req.user.role === 'admin' ? {} : { assignedTo: normalizeObjectId(req.user.id) }).toArray(),
    db.collection('products').countDocuments({}),
    db.collection('products').find({ stockQty: { $lte: LOW_STOCK_THRESHOLD } }).sort({ stockQty: 1 }).limit(5).toArray(),
    db.collection('employees').countDocuments({})
  ])

  const expiringWarranties = warranties
    .map(w => {
      const days = daysUntil(w.expiryDate)
      if (days === null || days < 0 || days > 30) return null
      return { ...w, daysUntilExpiration: days }
    })
    .filter(Boolean)
    .sort((a, b) => a.daysUntilExpiration - b.daysUntilExpiration)

  const dashboardStats = {
    customerCount,
    openOrderCount,
    warrantyCount: warranties.length,
    expiringWarranties,
    productCount,
    lowStockProducts,
    employeeCount
  }

  return reply.view('dashboard.pug', { user: req.user, dashboardStats })
})



// ================= KHÁCH HÀNG (CUSTOMERS) =================
// [Công dụng] Danh sách khách hàng: tìm kiếm, lọc sinh nhật, lọc chưa phân công; nhân viên thấy khách mình quản lý và khách của người mình làm phụ.
fastify.get('/customers', { preHandler: staff }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = buildContainsRegex(searchKeyword)
  const showBirthdayOnly = req.query.filter === 'birthday'
  // Chỉ admin: lọc các khách chưa có nhân viên chăm sóc (nhân viên không nhìn thấy khách chưa phân công)
  const showUnassignedOnly = req.query.filter === 'unassigned' && req.user.role === 'admin'

  // Nhân viên thấy khách mình chuyên quản + khách của những nhân viên mà mình là người chăm sóc phụ
  const myId = normalizeObjectId(req.user.id)
  const coveredIds = req.user.role === 'admin' ? [] : await getCoveredStaffIds(fastify.mongo.db, myId)
  const filter = req.user.role === 'admin' ? {} : { assignedTo: { $in: [myId, ...coveredIds] } }
  if (showUnassignedOnly) filter.assignedTo = null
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

  let customers = await fastify.mongo.db.collection('customers')
    .find(filter)
    .sort({ createdAt: -1 })
    .toArray()

  if (showBirthdayOnly) customers = customers.filter(c => isBirthdayThisMonth(c.birthDate))

  // Nhân viên phụ của khách = nhân viên phụ của người chuyên quản
  const ownerIds = [...new Set(customers.map(c => c.assignedTo).filter(Boolean).map(String))].map(id => new ObjectId(id))
  const owners = ownerIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: ownerIds } }).toArray()
    : []
  const backupOfOwner = new Map(owners.map(o => [o._id.toString(), o.backupStaffId ? o.backupStaffId.toString() : '']))
  const staffIds = [...owners.map(o => o._id), ...owners.map(o => o.backupStaffId).filter(Boolean)]
  const staffList = staffIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: staffIds } }).toArray()
    : []
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))

  const customersView = customers.map(c => ({
    ...c,
    assignedToName: c.assignedTo ? (staffNameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? POOL_NAME : 'Chưa phân công'),
    backupStaffName: (c.assignedTo && backupOfOwner.get(c.assignedTo.toString()))
      ? (staffNameById.get(backupOfOwner.get(c.assignedTo.toString())) || 'Chưa rõ') : '',
    // Chỉ là nhân viên phụ (không phải chuyên quản): xem được, chưa được sửa
    isBackupOnly: req.user.role !== 'admin' && String(c.assignedTo || '') !== String(req.user.id),
    isBirthdayMonth: isBirthdayThisMonth(c.birthDate),
    noStaff: !c.assignedTo // chưa có nhân viên chăm sóc -> huy hiệu đỏ
  }))

  return reply.view('customers.pug', {
    customers: customersView, user: req.user, searchKeyword,
    showBirthdayOnly, showUnassignedOnly
  })
})

// [Công dụng] Hiển thị form thêm khách hàng.
fastify.get('/customers/add', { preHandler: staff }, async (req, reply) => {
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
  return reply.view('customer_add.pug', {
    user: req.user, staffList
  })
})

// [Công dụng] Lưu khách hàng mới và tạo ngay lịch nhắc sinh nhật nếu sinh nhật trong tháng này.
fastify.post('/customers/add', { preHandler: staff }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body
  const primaryId = assignedTo ? normalizeObjectId(assignedTo) : normalizeObjectId(req.user.id)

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

  // Khách mới có sinh nhật trong tháng này -> tạo lịch nhắc ngay
  await syncCustomerBirthdayReminder(inserted.insertedId)

  reply.redirect('/customers')
})

// [Công dụng] Hiển thị form sửa khách (kiểm tra quyền; nhân viên không tự đổi người phụ trách).
fastify.get('/customers/edit/:id', { preHandler: staff }, async (req, reply) => {
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')
  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
  return reply.view('customer_edit.pug', {
    customer, staffList, user: req.user,
    // Khách đã có chuyên quản: chỉ admin đổi trực tiếp, nhân viên phải gửi yêu cầu bàn giao
    lockAssignee: req.user.role !== 'admin' && !!customer.assignedTo
  })
})

// [Công dụng] Lưu sửa khách và cập nhật lại lịch nhắc sinh nhật.
fastify.post('/customers/edit/:id', { preHandler: staff }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body

  const existing = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!existing) return reply.status(404).send('❌ Không tìm thấy khách hàng')
  if (!canAccessCustomer(req, existing)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }

  // Nhân viên không tự đổi chuyên quản của khách đã được phân công (phải gửi yêu cầu bàn giao cho admin)
  const lockAssignee = req.user.role !== 'admin' && !!existing.assignedTo
  const newAssignedTo = lockAssignee ? existing.assignedTo : (assignedTo ? normalizeObjectId(assignedTo) : null)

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

  // Đổi ngày sinh / người phụ trách -> cập nhật lịch nhắc sinh nhật
  await syncCustomerBirthdayReminder(req.params.id)

  reply.redirect('/customers')
})

// [Công dụng] Xóa khách (chỉ Admin) cùng toàn bộ dữ liệu liên quan: tài khoản, nhắc lịch, đơn, bảo hành, hoạt động, khiếu nại, thông báo, lịch sử bàn giao.
fastify.get('/customers/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const customerId = new ObjectId(req.params.id)
  const customerDoc = await fastify.mongo.db.collection('customers').findOne({ _id: customerId })
  if (customerDoc && customerDoc.userId) {
    // Khách hàng bị xóa thì tài khoản đăng nhập của họ cũng không còn ý nghĩa
    await fastify.mongo.db.collection('users').deleteOne({ _id: customerDoc.userId, role: 'customer' })
  }
  await fastify.mongo.db.collection('customers').deleteOne({ _id: customerId })
  await fastify.mongo.db.collection('reminders').deleteMany({ customerId })
  await fastify.mongo.db.collection('orders').deleteMany({ customerId })
  await fastify.mongo.db.collection('warranties').deleteMany({ customerId })
  await fastify.mongo.db.collection('activities').deleteMany({ customerId })
  await fastify.mongo.db.collection('complaints').deleteMany({ customerId })
  await fastify.mongo.db.collection('announcement_recipients').deleteMany({ customerId })
  await fastify.mongo.db.collection('handover_logs').deleteMany({ customerId })
  reply.redirect('/customers')
})

// [Công dụng] Hồ sơ chi tiết khách: đơn, hoạt động, bảo hành, lịch nhắc, lịch sử bàn giao; nhân viên phụ chỉ được xem.
fastify.get('/customers/detail/:id', { preHandler: staff }, async (req, reply) => {
  const customerId = new ObjectId(req.params.id)
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: customerId })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')

  // Nhân viên chăm sóc phụ (của người chuyên quản) được XEM để nắm tình hình khách, nhưng chưa được ghi chú / đặt lịch
  const assignedStaff = customer.assignedTo
    ? await fastify.mongo.db.collection('users').findOne({ _id: customer.assignedTo })
    : null
  const isBackupViewer = req.user.role !== 'admin' && !canAccessCustomer(req, customer) &&
    !!assignedStaff && !!assignedStaff.backupStaffId && assignedStaff.backupStaffId.toString() === String(req.user.id)
  if (!canAccessCustomer(req, customer) && !isBackupViewer) {
    return reply.status(403).send('❌ Bạn không có quyền xem khách hàng này')
  }

  const [orders, activities, warranties, reminders, backupStaff, handoverLogs] = await Promise.all([
    fastify.mongo.db.collection('orders').find({ customerId }).sort({ createdAt: -1 }).toArray(),
    fastify.mongo.db.collection('activities').find({ customerId }).sort({ createdAt: -1 }).toArray(),
    fastify.mongo.db.collection('warranties').find({ customerId }).sort({ purchaseDate: -1 }).toArray(),
    fastify.mongo.db.collection('reminders').find({ customerId }).sort({ dueDate: 1 }).toArray(),
    assignedStaff && assignedStaff.backupStaffId ? fastify.mongo.db.collection('users').findOne({ _id: assignedStaff.backupStaffId }) : null,
    fastify.mongo.db.collection('handover_logs').find({ customerId }).sort({ createdAt: -1 }).toArray()
  ])

  const staffIds = [...new Set(activities.filter(a => a.createdBy).map(a => a.createdBy.toString()))]
  const staffList = staffIds.length
    ? await fastify.mongo.db.collection('users').find({ _id: { $in: staffIds.map(id => new ObjectId(id)) } }).toArray()
    : []
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))

  const activitiesView = activities.map(a => ({
    ...a,
    createdAtText: formatDate(a.createdAt),
    createdByName: a.createdBy ? (staffNameById.get(a.createdBy.toString()) || 'Nhân viên') : 'Hệ thống'
  }))

  const ordersView = orders.map(o => ({ ...o, createdAtText: formatDate(o.createdAt) }))

  const warrantiesView = warranties.map(w => ({ ...w, effectiveStatus: warrantyEffectiveStatus(w) }))

  const remindersView = reminders.map(r => ({
    ...r,
    dueDateText: formatDate(r.dueDate),
    isOverdue: r.status !== 'Đã hoàn thành' && daysUntil(r.dueDate) !== null && daysUntil(r.dueDate) < 0
  }))

  return reply.view('customer_detail.pug', {
    customer, orders: ordersView, activities: activitiesView, warranties: warrantiesView,
    reminders: remindersView,
    assignedStaffName: assignedStaff ? (assignedStaff.name || assignedStaff.username) : (customer.pendingReassign ? POOL_NAME : 'Chưa phân công'),
    backupStaffName: backupStaff ? (backupStaff.name || backupStaff.username) : 'Chưa chỉ định',
    handoverLogs: handoverLogs.map(l => ({ ...l, createdAtText: formatDateTime(l.createdAt) })),
    isBackupViewer,
    activityTypes: ACTIVITY_TYPES,
    user: req.user
  })
})

// Ghi 1 hoạt động chăm sóc khách hàng THỦ CÔNG (gọi điện, nhắn Zalo, gặp trực tiếp...).
// Trước đây hệ thống chỉ tự sinh log khi có sự kiện đơn hàng/bảo hành - nhân viên không có
// cách nào ghi lại việc mình vừa tư vấn/chăm sóc khách, dù đây là chức năng lõi của CRM.
// [Công dụng] Ghi THỦ CÔNG hoạt động chăm sóc khách (gọi điện, Zalo, gặp trực tiếp...) - chức năng lõi của CRM.
fastify.post('/customers/:id/activities', { preHandler: staff }, async (req, reply) => {
  const customerId = normalizeObjectId(req.params.id)
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')

  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }

  const { type, note } = req.body
  if (String(note || '').trim()) {
    await logActivity(fastify.mongo.db, {
      customerId,
      type: ACTIVITY_TYPES.includes(type) ? type : 'Khác',
      note: String(note).trim(),
      userId: req.user.id
    })
  }

  reply.redirect(`/customers/detail/${req.params.id}`)
})

// ================= NHẮC LỊCH CHĂM SÓC KHÁCH HÀNG (REMINDERS) =================
// Trước đây "nhắc lịch chăm sóc sau bán hàng" chỉ là 1 dòng chữ trong activity, không có
// ngày hẹn, không có trạng thái xong/chưa xong, không hiện nhắc việc ở đâu cả. Nay thêm hẳn
// 1 collection "reminders" để nhân viên đặt lịch gọi lại/chăm sóc khách và được nhắc đúng hạn.

// [Công dụng] Đặt lịch nhắc chăm sóc/gọi lại khách thủ công với ngày hẹn.
fastify.post('/customers/:id/reminders', { preHandler: staff }, async (req, reply) => {
  const customerId = normalizeObjectId(req.params.id)
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')

  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }

  const { dueDate, note } = req.body
  if (dueDate) {
    const owner = customer.assignedTo || normalizeObjectId(req.user.id)
    await fastify.mongo.db.collection('reminders').insertOne({
      customerId,
      dueDate,
      note: note || '',
      status: REMINDER_STATUSES[0],
      assignedTo: owner,
      createdBy: normalizeObjectId(req.user.id),
      createdAt: new Date()
    })
  }

  reply.redirect(`/customers/detail/${req.params.id}`)
})

// Danh sách nhắc việc: mặc định "Chờ thực hiện" và sắp xếp theo ngày hẹn gần nhất trước
// [Công dụng] Danh sách nhắc việc: lọc theo trạng thái, giai đoạn chăm sóc, khoảng thời gian (hôm nay/quá hạn/tuần/tháng) kèm số đếm từng tab.
fastify.get('/reminders', { preHandler: staff }, async (req, reply) => {
  const showDone = req.query.filter === 'done'
  const filter = { ...scopeFilter(req, 'assignedTo') }
  filter.status = showDone ? 'Đã hoàn thành' : 'Chờ thực hiện'

  // Phân loại theo giai đoạn chăm sóc (theo trường "source"); "other" = lịch không thuộc 5 giai đoạn
  // (sinh nhật, thông tin tài khoản, lịch nhân viên tự đặt...)
  const stageKeys = Object.keys(REMINDER_STAGES)
  const stage = stageKeys.includes(req.query.stage) || req.query.stage === 'other' ? req.query.stage : ''

  // Lọc theo khoảng thời gian: hôm nay / tuần này / tháng này (rỗng = tất cả)
  const ranges = reminderPeriodRanges()
  // "Quá hạn" chỉ có ý nghĩa với việc chưa làm nên không dùng ở tab "Đã hoàn thành"
  const periodKeys = showDone ? ['today', 'week', 'month'] : ['today', 'overdue', 'week', 'month']
  const period = periodKeys.includes(req.query.period) ? req.query.period : ''
  const periodFilter = period ? { dueDate: ranges[period] } : {}
  const stageFilter = stage === 'other' ? { source: { $nin: stageKeys } } : (stage ? { source: stage } : {})

  const remindersCol = fastify.mongo.db.collection('reminders')

  // Đếm số lịch từng giai đoạn (cùng phạm vi quyền + trạng thái + khoảng thời gian đang chọn, chưa lọc giai đoạn)
  const countRows = await remindersCol.aggregate([
    { $match: { ...filter, ...periodFilter } },
    { $group: { _id: '$source', n: { $sum: 1 } } }
  ]).toArray()
  const stageCounts = { all: 0, other: 0 }
  for (const k of stageKeys) stageCounts[k] = 0
  for (const row of countRows) {
    stageCounts.all += row.n
    if (stageKeys.includes(row._id)) stageCounts[row._id] += row.n
    else stageCounts.other += row.n
  }
  const stageTabs = [
    { key: '', label: 'Tất cả', count: stageCounts.all },
    ...stageKeys.map(k => ({ key: k, label: REMINDER_STAGES[k].label, bg: REMINDER_STAGES[k].bg, color: REMINDER_STAGES[k].color, count: stageCounts[k] })),
    { key: 'other', label: 'Khác', count: stageCounts.other }
  ]

  // Đếm số việc theo khoảng thời gian (cùng phạm vi quyền + trạng thái + giai đoạn đang chọn)
  const [cntAll, cntToday, cntOverdue, cntWeek, cntMonth] = await Promise.all([
    remindersCol.countDocuments({ ...filter, ...stageFilter }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.today }),
    showDone ? 0 : remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.overdue }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.week }),
    remindersCol.countDocuments({ ...filter, ...stageFilter, dueDate: ranges.month })
  ])
  const periodTabs = [
    { key: '', label: 'Tất cả', count: cntAll },
    { key: 'today', label: 'Công việc hôm nay', count: cntToday, highlight: true, hint: 'Số việc có hẹn hôm nay' },
    ...(showDone ? [] : [{ key: 'overdue', label: 'Quá hạn', count: cntOverdue, highlight: true, hint: 'Số việc đã quá ngày hẹn mà chưa làm' }]),
    { key: 'week', label: 'Công việc tuần này', count: cntWeek },
    { key: 'month', label: 'Công việc tháng này', count: cntMonth }
  ]

  const reminders = await remindersCol
    .find({ ...filter, ...stageFilter, ...periodFilter })
    .sort({ dueDate: 1 })
    .toArray()

  const customerIds = reminders.filter(r => r.customerId).map(r => r.customerId)
  const customers = customerIds.length
    ? await fastify.mongo.db.collection('customers').find({ _id: { $in: customerIds } }).toArray()
    : []
  const customerById = new Map(customers.map(c => [c._id.toString(), c]))

  const remindersView = reminders.map(r => {
    const days = daysUntil(r.dueDate)
    return {
      ...r,
      dueDateText: formatDate(r.dueDate),
      customer: r.customerId ? customerById.get(r.customerId.toString()) : null,
      stage: REMINDER_STAGES[r.source] || null,
      isOverdue: r.status !== 'Đã hoàn thành' && days !== null && days < 0
    }
  })

  return reply.view('reminders.pug', { reminders: remindersView, user: req.user, showDone, stage, stageTabs, period, periodTabs })
})

// ----- Hoàn thành lịch nhắc: bắt buộc chọn HÌNH THỨC chăm sóc đã thực hiện -----
// Ô chọn nằm ngay cạnh nút "Đánh dấu xong". Hình thức được lưu trên lịch nhắc và ghi vào lịch sử
// chăm sóc (activities) của khách hàng để biết khách đã được chăm sóc bằng cách nào.
// [Công dụng] Các hình thức chăm sóc phải chọn khi hoàn thành lịch nhắc, ánh xạ sang loại hoạt động ghi vào lịch sử khách.
const CARE_METHODS = [
  { value: 'Gọi điện', activityType: 'Gọi điện tư vấn' },
  { value: 'SMS/Zalo', activityType: 'Nhắn tin/Zalo' },
  { value: 'Khác', activityType: 'Khác' }
]
// Chỉ cho quay lại trang lịch nhắc hoặc hồ sơ khách (chống chuyển hướng ra ngoài)
// [Công dụng] Chỉ cho quay lại trang lịch nhắc hoặc hồ sơ khách (chống chuyển hướng ra ngoài - open redirect).
const REMINDER_BACK_PATTERN = /^\/(reminders(\?[A-Za-z0-9=&_-]*)?|customers\/detail\/[a-f0-9]{24})$/

// [Công dụng] Kiểm tra đường dẫn 'back' hợp lệ, không hợp lệ thì về /reminders.
function reminderBackPath(value) {
  const v = String(value || '')
  return REMINDER_BACK_PATTERN.test(v) ? v : '/reminders'
}

// [Công dụng] Hoàn thành lịch nhắc: bắt buộc chọn hình thức chăm sóc, cập nhật nguyên tử (chống bấm 2 lần) và ghi lịch sử chăm sóc cho khách.
fastify.post('/reminders/done/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const back = reminderBackPath(body.back)

  const id = normalizeObjectId(req.params.id)
  const reminder = id ? await db.collection('reminders').findOne({ _id: id }) : null
  if (!reminder) return reply.status(404).send('❌ Không tìm thấy lịch nhắc')
  const customer = reminder.customerId ? await db.collection('customers').findOne({ _id: reminder.customerId }) : null
  if (!(canActOnRecord(req, reminder) || (customer && canAccessCustomer(req, customer)))) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên lịch nhắc này')
  }
  if (reminder.status === REMINDER_STATUSES[1]) return reply.redirect(back)

  const method = CARE_METHODS.find(m => m.value === body.method)
  if (!method) return reply.status(400).send('❌ Vui lòng chọn hình thức chăm sóc (Gọi điện, SMS/Zalo hoặc Khác) trước khi đánh dấu xong')

  // Điều kiện status nằm trong câu lệnh update: bấm 2 lần / 2 người cùng bấm cũng chỉ hoàn thành và ghi log 1 lần
  const result = await db.collection('reminders').updateOne(
    { _id: reminder._id, status: { $ne: REMINDER_STATUSES[1] } },
    { $set: {
      status: REMINDER_STATUSES[1],
      completedAt: new Date(),
      completedBy: normalizeObjectId(req.user.id),
      completionMethod: method.value
    } }
  )
  if (result.modifiedCount === 0) return reply.redirect(back)

  // Để lại dấu vết trên hồ sơ khách. Đây cũng là "tương tác" để lịch "Nguy cơ rời bỏ" tính lại mốc 90 ngày.
  if (reminder.customerId) {
    const stageLabel = REMINDER_STAGES[reminder.source] ? ` (${REMINDER_STAGES[reminder.source].label})` : ''
    await logActivity(db, {
      customerId: reminder.customerId,
      orderId: reminder.orderId,
      type: method.activityType,
      note: `Hoàn thành lịch chăm sóc${stageLabel} bằng ${method.value}: ${reminder.note || ''}`.trim(),
      userId: req.user.id
    })
  }
  reply.redirect(back)
})

// [Công dụng] Xóa một lịch nhắc.
fastify.get('/reminders/delete/:id', { preHandler: staff }, async (req, reply) => {
  await fastify.mongo.db.collection('reminders').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/reminders')
})

// ================= SẢN PHẨM / KHO ĐIỆN THOẠI (PRODUCTS) =================
// Danh sách hiển thị: Mã SP, Tên SP, Hãng, Danh mục, Tồn kho, Chi tiết.
// Trang "Chi tiết" hiển thị: tên SP, mã SP, bảo hành, loại, hãng, màu.
// [Công dụng] Danh sách sản phẩm/kho: tìm kiếm, lọc sắp hết hàng (lọc này ẩn với khách).
fastify.get('/products', { preHandler: [auth] }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = buildContainsRegex(searchKeyword)
  const filter = {}
  if (searchRegex) {
    filter.$or = [{ name: searchRegex }, { sku: searchRegex }, { brand: searchRegex }, { category: searchRegex }]
  }
  // Bộ lọc "sắp hết hàng" là thông tin nội bộ -> không áp dụng cho khách hàng
  const showLowStockOnly = req.query.filter === 'lowstock' && req.user.role !== 'customer'
  if (showLowStockOnly) filter.stockQty = { $lte: LOW_STOCK_THRESHOLD }

  const products = await fastify.mongo.db.collection('products').find(filter).sort({ createdAt: -1 }).toArray()

  return reply.view('products.pug', { products, user: req.user, searchKeyword, showLowStockOnly })
})

// [Công dụng] Chi tiết sản phẩm: tên, mã, bảo hành, loại, hãng, màu.
fastify.get('/products/detail/:id', { preHandler: [auth] }, async (req, reply) => {
  const productId = normalizeObjectId(req.params.id)
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  return reply.view('product_detail.pug', { product, user: req.user })
})

// [Công dụng] Hiển thị form thêm sản phẩm (chỉ Admin).
fastify.get('/products/add', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  return reply.view('product_add.pug', { user: req.user, brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, productTypes: PRODUCT_TYPES })
})

// [Công dụng] Lưu sản phẩm mới, tự sinh mã SP nếu để trống.
fastify.post('/products/add', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {}
  const data = parseProductFields(body)

  await fastify.mongo.db.collection('products').insertOne({
    ...data,
    sku: data.sku || `SP-${Date.now().toString().slice(-6)}`,
    createdAt: new Date()
  })
  reply.redirect('/products')
})

// [Công dụng] Hiển thị form sửa sản phẩm (chỉ Admin).
fastify.get('/products/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const productId = normalizeObjectId(req.params.id)
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  return reply.view('product_edit.pug', { product, user: req.user, brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, productTypes: PRODUCT_TYPES })
})

// [Công dụng] Lưu sửa sản phẩm, không ghi đè mã SP bằng chuỗi rỗng.
fastify.post('/products/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {}
  const updateSet = parseProductFields(body)
  // Không ghi đè mã SP bằng chuỗi rỗng
  if (!updateSet.sku) delete updateSet.sku

  await fastify.mongo.db.collection('products').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: updateSet,
      // Đã bỏ mục "Trạng thái" -> dọn trường status cũ (nếu có) khỏi dữ liệu
      $unset: { status: '' }
    }
  )
  reply.redirect('/products')
})

// ----- NHẬP SẢN PHẨM TỪ FILE EXCEL (chỉ Admin) -----
// File Excel không có cột Mã SP: mã luôn được hệ thống tự sinh. Mỗi dòng được so khớp theo Tên + Màu
// (trùng thì cập nhật, không trùng thì thêm mới). Ô trống ở sản phẩm đã có thì giữ nguyên giá trị cũ.
// Cột Tồn kho xử lý theo chế độ admin chọn trên form: Cộng dồn (mặc định) hoặc Ghi đè.
// [Công dụng] Cấu hình nhập sản phẩm từ Excel (chỉ Admin): so khớp theo Tên + Màu, chế độ tồn kho Cộng dồn hoặc Ghi đè, giới hạn số lỗi hiển thị/lưu, nơi lưu file gốc.
const PRODUCT_IMPORT_OPTIONS = { brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, types: PRODUCT_TYPES }
const IMPORT_ERRORS_SHOWN = 100
const IMPORT_HISTORY_MAX_ERRORS = 500           // số dòng lỗi tối đa lưu kèm mỗi bản ghi lịch sử
const IMPORT_FILES_DIR = path.join(__dirname, 'import_files') // nơi lưu file Excel gốc (ngoài thư mục public)
const IMPORT_MODE_ADD = 'add'                   // Cộng dồn: tồn kho trong file được CỘNG vào tồn kho hiện có
const IMPORT_MODE_OVERWRITE = 'overwrite'       // Ghi đè: tồn kho trong file THAY THẾ tồn kho hiện có
const IMPORT_MODE_LABELS = { [IMPORT_MODE_ADD]: 'Cộng dồn', [IMPORT_MODE_OVERWRITE]: 'Ghi đè' }

// [Công dụng] Đổi số byte thành KB/MB để hiển thị dung lượng file.
function formatFileSize(bytes) {
  const n = Number(bytes || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}

// Sinh mã SP tự động, đảm bảo không trùng mã đã có trong DB
// [Công dụng] Sinh mã SP tự động, đảm bảo không trùng mã đã có trong DB.
async function generateUniqueSku(col, seed) {
  let n = Number(seed)
  for (;;) {
    const sku = `SP-${String(n).slice(-6)}`
    if (!(await col.findOne({ sku }, { projection: { _id: 1 } }))) return sku
    n++
  }
}

// [Công dụng] Hiển thị trang nhập sản phẩm từ Excel.
fastify.get('/products/import', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  return reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: IMPORT_MODE_ADD })
})

// [Công dụng] Tải file Excel mẫu để nhập sản phẩm.
fastify.get('/products/import/template', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const buffer = await buildProductTemplate(PRODUCT_IMPORT_OPTIONS)
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', 'attachment; filename="mau_nhap_san_pham.xlsx"')
    .send(Buffer.from(buffer))
})

// Chế độ nhập tồn kho (chọn trên form, gửi kèm file):
//  - add (mặc định): số trong file được CỘNG DỒN vào tồn kho hiện có (đang 2, file ghi 5 -> 7)
//  - overwrite: số trong file GHI ĐÈ tồn kho hiện có (đang 2, file ghi 5 -> 5), dùng khi kiểm kê
// Mỗi lần nhập (đã đọc được file) đều được ghi vào collection "product_imports" cùng file Excel gốc
// (lưu trong thư mục import_files) để tra cứu / tải lại / đối chiếu sau này.
// [Công dụng] Xử lý file Excel: đọc, thêm mới hoặc cập nhật từng dòng, xử lý tồn kho theo chế độ, lưu file gốc và ghi lịch sử nhập kèm tồn kho trước/sau.
fastify.post('/products/import', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  let importMode = IMPORT_MODE_ADD
  const show = extra => reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: importMode, ...extra })

  let file
  try {
    file = await req.file()
  } catch (err) {
    return show({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  }
  if (!file) return show({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  if (!/\.xlsx$/i.test(file.filename || '')) return show({ error: 'Chỉ hỗ trợ file Excel định dạng .xlsx (Lưu dạng: Excel Workbook).' })

  let buffer
  try {
    buffer = await file.toBuffer()
  } catch (err) {
    return show({ error: 'File quá lớn (tối đa 5MB).' })
  }

  // Ô chọn chế độ nằm TRƯỚC ô chọn file trong form nên đã có sẵn trong file.fields
  const modeField = file.fields && file.fields.mode
  if (modeField && modeField.value === IMPORT_MODE_OVERWRITE) importMode = IMPORT_MODE_OVERWRITE

  let parsed
  try {
    parsed = await parseProductsWorkbook(buffer, PRODUCT_IMPORT_OPTIONS)
  } catch (err) {
    fastify.log.error(err)
    return show({ error: 'Không đọc được file. Hãy chắc chắn đây là file .xlsx hợp lệ (nên dùng file mẫu).' })
  }
  if (parsed.fatal) return show({ error: parsed.fatal })

  // Lưu file gốc lên đĩa (tên ngẫu nhiên, không dùng tên người dùng đặt để tránh trùng / path traversal)
  const storedName = `${crypto.randomUUID()}.xlsx`
  let fileSaved = false
  try {
    await fs.promises.mkdir(IMPORT_FILES_DIR, { recursive: true })
    await fs.promises.writeFile(path.join(IMPORT_FILES_DIR, storedName), buffer)
    fileSaved = true
  } catch (err) {
    fastify.log.error(err)
  }

  const col = fastify.mongo.db.collection('products')
  const errors = [...parsed.errors]
  const changes = []   // chi tiết từng dòng đã xử lý: để xem lại tồn kho trước/sau
  let created = 0
  let updated = 0
  let skuSeed = Date.now()

  for (const { rowNumber, data } of parsed.rows) {
    try {
      // Tìm sản phẩm đã có theo Tên + Màu (không phân biệt hoa/thường)
      const nameRegex = new RegExp(`^${escapeRegex(data.name)}$`, 'i')
      const colorFilter = data.color
        ? { color: data.color }
        : { $or: [{ color: { $exists: false } }, { color: '' }] }
      const existing = await col.findOne({ name: nameRegex, ...colorFilter })

      if (existing) {
        const before = Number(existing.stockQty || 0)
        const { stockQty: fileQty, ...otherFields } = data
        const update = { $set: { ...otherFields, updatedAt: new Date() }, $unset: { status: '' } }
        let after = before
        // Chỉ đụng tới tồn kho khi ô "Tồn kho" trong file có giá trị (ô trống = giữ nguyên)
        if (fileQty !== undefined) {
          if (importMode === IMPORT_MODE_ADD) {
            if (fileQty) update.$inc = { stockQty: fileQty }
            after = before + fileQty
          } else {
            update.$set.stockQty = fileQty
            after = fileQty
          }
        }
        await col.updateOne({ _id: existing._id }, update)
        updated++
        changes.push({
          rowNumber, action: 'updated', sku: existing.sku || '', name: existing.name,
          color: existing.color || '', stockBefore: before, stockAfter: after
        })
      } else {
        const sku = await generateUniqueSku(col, skuSeed++)
        const doc = {
          brand: 'Khác',
          category: 'Điện thoại',
          stockQty: 0,
          productType: PRODUCT_TYPES[0],
          warrantyMonths: 12,
          color: '',
          ...data,
          sku,
          createdAt: new Date()
        }
        await col.insertOne(doc)
        created++
        changes.push({
          rowNumber, action: 'created', sku, name: doc.name,
          color: doc.color || '', stockBefore: 0, stockAfter: doc.stockQty
        })
      }
    } catch (err) {
      fastify.log.error(err)
      errors.push({ rowNumber, message: 'Lỗi hệ thống khi lưu dòng này' })
    }
  }

  errors.sort((a, b) => a.rowNumber - b.rowNumber)

  // Ghi lịch sử nhập. Nếu bước này lỗi thì chỉ log, không làm hỏng kết quả nhập vừa xong.
  let historyId = null
  try {
    const inserted = await fastify.mongo.db.collection('product_imports').insertOne({
      fileName: file.filename,
      storedName: fileSaved ? storedName : null,
      fileSize: buffer.length,
      mode: importMode,
      totalRows: parsed.totalRows,
      created,
      updated,
      skipped: errors.length,
      errors: errors.slice(0, IMPORT_HISTORY_MAX_ERRORS),
      changes,
      importedBy: normalizeObjectId(req.user.id),
      importedByName: req.user.name || req.user.username || '',
      createdAt: new Date()
    })
    historyId = inserted.insertedId.toString()
  } catch (err) {
    fastify.log.error(err)
  }

  return show({
    result: {
      fileName: file.filename,
      totalRows: parsed.totalRows,
      created,
      updated,
      skipped: errors.length,
      errors: errors.slice(0, IMPORT_ERRORS_SHOWN),
      moreErrors: Math.max(0, errors.length - IMPORT_ERRORS_SHOWN),
      modeText: IMPORT_MODE_LABELS[importMode],
      historyId
    }
  })
})

// ----- LỊCH SỬ NHẬP SẢN PHẨM TỪ EXCEL (chỉ Admin) -----
// [Công dụng] Danh sách lịch sử các lần nhập Excel (chỉ Admin).
fastify.get('/products/import/history', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const HISTORY_LIMIT = 200
  const list = await fastify.mongo.db.collection('product_imports')
    .find({}, { projection: { changes: 0, errors: 0 } })
    .sort({ createdAt: -1 })
    .limit(HISTORY_LIMIT)
    .toArray()

  const imports = list.map(i => ({
    ...i,
    id: i._id.toString(),
    createdAtText: formatDateTime(i.createdAt),
    modeText: IMPORT_MODE_LABELS[i.mode] || 'Ghi đè',
    sizeText: formatFileSize(i.fileSize),
    hasFile: !!i.storedName
  }))
  return reply.view('products_import_history.pug', { user: req.user, imports, historyLimit: HISTORY_LIMIT })
})

// [Công dụng] Chi tiết một lần nhập: dòng đã xử lý, lỗi, tồn kho trước/sau.
fastify.get('/products/import/history/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const id = normalizeObjectId(req.params.id)
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')

  const imp = {
    ...record,
    id: record._id.toString(),
    createdAtText: formatDateTime(record.createdAt),
    modeText: IMPORT_MODE_LABELS[record.mode] || 'Ghi đè',
    sizeText: formatFileSize(record.fileSize),
    hasFile: !!record.storedName,
    errors: record.errors || [],
    changes: record.changes || [],
    moreErrors: Math.max(0, (record.skipped || 0) - (record.errors || []).length)
  }
  return reply.view('products_import_history_detail.pug', { user: req.user, imp })
})

// Tải lại đúng file Excel đã upload của lần nhập đó
// [Công dụng] Tải lại đúng file Excel đã upload của lần nhập đó (chặn thoát thư mục bằng path.basename).
fastify.get('/products/import/history/:id/download', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const id = normalizeObjectId(req.params.id)
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')
  if (!record.storedName) return reply.status(404).send('❌ Lần nhập này không có file đính kèm')

  // path.basename: chỉ lấy tên file, chặn mọi cố gắng thoát khỏi thư mục import_files
  const filePath = path.join(IMPORT_FILES_DIR, path.basename(record.storedName))
  try {
    await fs.promises.access(filePath)
  } catch (err) {
    return reply.status(404).send('❌ File gốc không còn trên máy chủ (có thể đã bị xóa)')
  }

  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="import_${record._id}.xlsx"; filename*=UTF-8''${encodeURIComponent(record.fileName || 'import.xlsx')}`)
    .send(fs.createReadStream(filePath))
})

// [Công dụng] Xóa sản phẩm (chỉ Admin).
fastify.get('/products/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  await fastify.mongo.db.collection('products').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/products')
})

// ================= ĐƠN HÀNG BÁN (ORDERS) - trước là "deals" =================
// [Công dụng] Danh sách đơn hàng bán, tìm theo mã đơn, giới hạn theo quyền nhân viên.
fastify.get('/orders', { preHandler: staff }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = buildContainsRegex(searchKeyword)
  const filter = { ...scopeFilter(req, 'assignedTo') }
  if (searchRegex) filter.orderCode = searchRegex

  const orders = await fastify.mongo.db.collection('orders').find(filter).sort({ createdAt: -1 }).toArray()

  const customers = await fastify.mongo.db.collection('customers').find().toArray()
  const customerNameById = new Map(customers.map(c => [c._id.toString(), c.name]))

  const ordersView = orders.map(o => ({
    ...o,
    customerName: o.customerId ? (customerNameById.get(o.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ',
    itemSummary: (o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', '),
    createdAtText: formatDate(o.createdAt)
  }))

  return reply.view('orders.pug', { orders: ordersView, user: req.user, searchKeyword })
})

// Chi tiết đơn hàng (dùng cho cả đơn đang xử lý lẫn đã xác nhận)
// [Công dụng] Chi tiết đơn: khách, sản phẩm, bảo hành, lịch sử hoạt động liên quan.
fastify.get('/orders/detail/:id', { preHandler: staff }, async (req, reply) => {
  const orderId = normalizeObjectId(req.params.id)
  const order = orderId ? await fastify.mongo.db.collection('orders').findOne({ _id: orderId }) : null
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền xem đơn hàng này')

  const db = fastify.mongo.db
  const productIds = (order.items || []).map(i => i.productId).filter(Boolean)
  const [customer, assignedStaff, products, warranties, activities] = await Promise.all([
    order.customerId ? db.collection('customers').findOne({ _id: order.customerId }) : null,
    order.assignedTo ? db.collection('users').findOne({ _id: order.assignedTo }) : null,
    productIds.length ? db.collection('products').find({ _id: { $in: productIds } }).toArray() : [],
    db.collection('warranties').find({ orderId: order._id }).sort({ purchaseDate: -1 }).toArray(),
    db.collection('activities').find({ orderId: order._id }).sort({ createdAt: -1 }).toArray()
  ])

  const productById = new Map(products.map(p => [p._id.toString(), p]))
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

  const staffIds = [...new Set(activities.filter(a => a.createdBy).map(a => a.createdBy.toString()))]
  const staffList = staffIds.length
    ? await db.collection('users').find({ _id: { $in: staffIds.map(id => new ObjectId(id)) } }).toArray()
    : []
  const staffNameById = new Map(staffList.map(s => [s._id.toString(), s.name || s.username]))
  const activitiesView = activities.map(a => ({
    ...a,
    createdAtText: formatDate(a.createdAt),
    createdByName: a.createdBy ? (staffNameById.get(a.createdBy.toString()) || 'Nhân viên') : 'Hệ thống'
  }))
  const warrantiesView = warranties.map(w => ({ ...w, effectiveStatus: warrantyEffectiveStatus(w) }))

  return reply.view('order_detail.pug', {
    order: {
      ...order,
      createdAtText: formatDate(order.createdAt),
      confirmedAtText: order.confirmedAt ? formatDate(order.confirmedAt) : ''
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

// [Công dụng] Hiển thị form tạo đơn (khách trong phạm vi quyền + danh sách sản phẩm).
fastify.get('/orders/add', { preHandler: staff }, async (req, reply) => {
  const [customers, products] = await Promise.all([
    fastify.mongo.db.collection('customers').find(scopeFilter(req, 'assignedTo')).sort({ name: 1 }).toArray(),
    fastify.mongo.db.collection('products').find().sort({ name: 1 }).toArray()
  ])
  return reply.view('order_add.pug', { customers, products, user: req.user, error: null, form: null })
})

// [Công dụng] Tạo đơn: gộp dòng trùng sản phẩm, kiểm tra tồn kho, trừ kho nguyên tử trước khi tạo (lỗi thì hoàn kho), gán đúng nhân viên phụ trách và ghi lịch sử.
fastify.post('/orders/add', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const { customerId, note } = req.body
  const productIds = toArrayField(req.body.productId)
  const quantities = toArrayField(req.body.quantity)

  // Hiển thị lại form tạo đơn kèm thông báo lỗi, giữ nguyên dữ liệu nhân viên đã nhập
  const renderError = async message => {
    const [customers, products] = await Promise.all([
      db.collection('customers').find(scopeFilter(req, 'assignedTo')).sort({ name: 1 }).toArray(),
      db.collection('products').find().sort({ name: 1 }).toArray()
    ])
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
  const merged = new Map()
  for (let i = 0; i < productIds.length; i++) {
    const pid = normalizeObjectId(productIds[i])
    const qty = Math.floor(Number(quantities[i]) || 0)
    if (!pid || qty <= 0) continue
    const key = pid.toString()
    if (merged.has(key)) {
      merged.get(key).quantity += qty
    } else {
      const product = await db.collection('products').findOne({ _id: pid })
      if (!product) continue
      merged.set(key, { product, quantity: qty })
    }
  }

  if (merged.size === 0) {
    return renderError('Vui lòng chọn ít nhất một sản phẩm và số lượng hợp lệ.')
  }

  // ----- Kiểm tra tồn kho trước khi tạo đơn -----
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
    return renderError(`Đơn hàng này hiện không có sẵn: ${problems.join('; ')}.`)
  }

  const items = [...merged.values()].map(({ product, quantity }) => ({
    productId: product._id,
    productName: product.name,
    quantity
  }))

  // Trừ kho nguyên tử TRƯỚC khi tạo đơn (chặn trường hợp 2 người cùng mua món cuối cùng)
  const reservation = await reserveStock(items)
  if (!reservation.ok) {
    return renderError(`Đơn hàng này hiện không có sẵn: "${reservation.failedItem.productName}" vừa hết hàng hoặc không đủ số lượng.`)
  }

  const orderCode = `DH-${Date.now().toString().slice(-6)}`
  const owner = await resolveOwner(db, customerId, req.user.id)

  let insertedId
  try {
    const result = await db.collection('orders').insertOne({
      orderCode,
      customerId: normalizeObjectId(customerId),
      items,
      assignedTo: owner,
      note: note || '',
      status: 'open',
      createdAt: new Date(),
      updatedAt: new Date()
    })
    insertedId = result.insertedId
  } catch (err) {
    // Tạo đơn lỗi -> hoàn lại kho đã trừ để không bị hụt hàng oan
    await adjustStock(items, 1)
    throw err
  }

  await logActivity(db, {
    customerId,
    orderId: insertedId,
    type: 'Đơn hàng',
    note: `Tạo đơn ${orderCode} - ${items.length} sản phẩm`,
    userId: req.user.id
  })

  reply.redirect('/orders')
})

// [Công dụng] Hiển thị form sửa đơn (kiểm tra quyền).
fastify.get('/orders/edit/:id', { preHandler: staff }, async (req, reply) => {
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')
  const customers = await fastify.mongo.db.collection('customers').find().sort({ name: 1 }).toArray()
  // Danh sách nhân viên để đổi người phụ trách (chỉ admin mới thấy/dùng ô này)
  const staffList = req.user.role === 'admin'
    ? await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
    : []
  return reply.view('order_edit.pug', { order, customers, staffList, user: req.user })
})

// Lưu ý: danh sách sản phẩm trong đơn không chỉnh sửa được ở đây để tránh sai lệch tồn kho.
// Muốn thay đổi sản phẩm/số lượng, xóa đơn (admin, tự hoàn kho nếu đang xử lý) rồi tạo đơn mới.
// [Công dụng] Lưu sửa đơn (khách, ghi chú); chỉ admin đổi được người phụ trách và có ghi lịch sử. Không sửa sản phẩm để tránh sai lệch tồn kho.
fastify.post('/orders/edit/:id', { preHandler: staff }, async (req, reply) => {
  const existingOrder = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (!existingOrder) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, existingOrder)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')

  const db = fastify.mongo.db
  const { customerId, note } = req.body
  let owner = await resolveOwner(db, customerId, req.user.id)

  // Đổi người phụ trách: chỉ admin được phép (nhân viên tự đổi sẽ mất quyền với đơn / giao đơn cho người khác).
  // Server kiểm tra lại người được chọn có phải nhân viên hợp lệ, không tin dữ liệu từ form.
  let newStaff = null
  if (req.user.role === 'admin') {
    const assignedToId = normalizeObjectId(req.body.assignedTo)
    if (assignedToId) {
      newStaff = await db.collection('users').findOne({ _id: assignedToId, role: { $in: STAFF_ROLES } })
      if (!newStaff) return reply.status(400).send('❌ Người phụ trách không hợp lệ')
      owner = newStaff._id
    } else if (existingOrder.assignedTo) {
      owner = existingOrder.assignedTo // không chọn gì -> giữ nguyên người phụ trách hiện tại
    }
  }

  await fastify.mongo.db.collection('orders').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: {
        customerId: normalizeObjectId(customerId),
        assignedTo: owner,
        note: note || '',
        updatedAt: new Date()
      }
    }
  )

  // Ghi lịch sử khi người phụ trách thay đổi
  if (newStaff && String(existingOrder.assignedTo || '') !== String(newStaff._id)) {
    const oldStaff = existingOrder.assignedTo
      ? await db.collection('users').findOne({ _id: existingOrder.assignedTo })
      : null
    await logActivity(db, {
      customerId: normalizeObjectId(customerId) || existingOrder.customerId,
      orderId: existingOrder._id,
      type: 'Đơn hàng',
      note: `Đổi người phụ trách đơn ${existingOrder.orderCode}: ${oldStaff ? (oldStaff.name || oldStaff.username) : 'Chưa phân công'} → ${newStaff.name || newStaff.username}`,
      userId: req.user.id
    })
  }
  reply.redirect('/orders')
})

// Xác nhận đơn hàng: đây là CRM nên chỉ ghi nhận nhân viên đã xác nhận đơn với khách,
// không theo dõi quá trình giao dịch thực tế (hoàn tất / hủy). Tồn kho đã trừ lúc tạo đơn nên giữ nguyên.
// [Công dụng] Xác nhận đơn: đánh dấu confirmed, tự tạo lịch chăm sóc sau bán (7 ngày, 1 tháng) và lịch Đang dùng/Tái mua, ghi lịch sử.
fastify.get('/orders/confirm/:id', { preHandler: staff }, async (req, reply) => {
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền thao tác trên đơn hàng này')
  if (order.status !== 'open') return reply.redirect('/orders')
  await fastify.mongo.db.collection('orders').updateOne(
    { _id: new ObjectId(req.params.id) },
    { $set: { status: 'confirmed', confirmedAt: new Date(), updatedAt: new Date() } }
  )

  // Tự tạo lịch chăm sóc sau bán hàng (7 ngày, 1 tháng) cho nhân viên phụ trách khách.
  // Lỗi ở bước này không được làm hỏng việc xác nhận đơn (đơn đã được cập nhật ở trên).
  let followupLabels = []
  if (order.customerId) {
    try {
      const db = fastify.mongo.db
      const owner = await resolveOwner(db, order.customerId, req.user.id)
      const itemSummary = (order.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
      for (const f of AFTER_SALES_FOLLOWUPS) {
        const created = await createAutoReminder(db, {
          autoKey: `after-sales:${order._id}:${f.days}d`,
          customerId: order.customerId,
          dueDate: addDaysFromToday(f.days),
          note: `Chăm sóc sau bán hàng (${f.label}) - đơn ${order.orderCode} (${itemSummary}): ${f.prompt}.`,
          assignedTo: owner,
          source: 'after-sales',
          orderId: order._id
        })
        if (created) followupLabels.push(f.label)
      }
    } catch (err) {
      fastify.log.error(err)
    }
  }

  // Tạo luôn các lịch "Đang dùng" (3/6/12 tháng) và "Tái mua" (18 tháng) cho đơn vừa xác nhận
  await generateLifecycleReminders()

  await logActivity(fastify.mongo.db, {
    customerId: order.customerId,
    orderId: order._id,
    type: 'Đơn hàng',
    note: followupLabels.length
      ? `Xác nhận đơn ${order.orderCode}. Đã tự tạo lịch chăm sóc sau bán hàng: ${followupLabels.join(', ')}.`
      : `Xác nhận đơn ${order.orderCode}.`,
    userId: req.user.id
  })
  reply.redirect('/orders')
})

// CHỈ ADMIN được xóa đơn hàng (trước đây mọi nhân viên đều xóa được, kể cả đơn đã hoàn tất,
// và không hề để lại dấu vết - rủi ro che giấu doanh thu). Nay giới hạn quyền + ghi log.
// [Công dụng] Xóa đơn (chỉ Admin): hoàn kho nếu đơn còn đang xử lý, xóa lịch nhắc tự động chờ thực hiện, ghi log để chống che giấu doanh thu.
fastify.get('/orders/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (order && order.status === 'open') {
    await adjustStock(order.items, 1)
  }
  await fastify.mongo.db.collection('orders').deleteOne({ _id: new ObjectId(req.params.id) })
  if (order) {
    // Đơn đã xóa thì không còn lý do nhắc chăm sóc sau bán hàng cho đơn đó
    await fastify.mongo.db.collection('reminders').deleteMany({
      orderId: order._id, auto: true, status: 'Chờ thực hiện'
    })
    await logActivity(fastify.mongo.db, {
      customerId: order.customerId,
      orderId: order._id,
      type: 'Đơn hàng',
      note: `Đã XÓA đơn ${order.orderCode} (bởi quản trị viên).`,
      userId: req.user.id
    })
  }
  reply.redirect('/orders')
})

// ================= PHIẾU BẢO HÀNH (WARRANTIES) - trước là "contracts" =================
// [Công dụng] Danh sách phiếu bảo hành, tìm theo mã, lọc sắp hết hạn trong 30 ngày.
fastify.get('/warranties', { preHandler: staff }, async (req, reply) => {
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = buildContainsRegex(searchKeyword)
  const filter = { ...scopeFilter(req, 'assignedTo') }
  if (searchRegex) filter.warrantyCode = searchRegex

  let warranties = await fastify.mongo.db.collection('warranties').find(filter).sort({ purchaseDate: -1 }).toArray()

  const showExpiringOnly = req.query.filter === 'expiring'
  if (showExpiringOnly) {
    warranties = warranties.filter(w => {
      const days = daysUntil(w.expiryDate)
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
    effectiveStatus: warrantyEffectiveStatus(w)
  }))

  return reply.view('warranties.pug', { warranties: warrantiesView, user: req.user, searchKeyword, showExpiringOnly })
})

// [Công dụng] Form tạo bảo hành - chỉ tạo từ đơn hàng, ẩn các sản phẩm đã có phiếu bảo hành.
fastify.get('/warranties/add', { preHandler: staff }, async (req, reply) => {
  const orderId = req.query.orderId ? normalizeObjectId(req.query.orderId) : null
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
  const defaultPurchaseDate = order ? toDateInputValue(order.createdAt) : ''

  // Mỗi sản phẩm trong 1 đơn chỉ được tạo bảo hành 1 lần: loại các sản phẩm đã có phiếu khỏi danh sách chọn
  let availableItems = []
  let warrantiedItems = []
  if (order) {
    const existing = await fastify.mongo.db.collection('warranties')
      .find({ orderId: order._id }, { projection: { productId: 1 } }).toArray()
    const warrantiedIds = new Set(existing.filter(w => w.productId).map(w => String(w.productId)))
    const items = order.items || []
    availableItems = items.filter(i => i.productId && !warrantiedIds.has(String(i.productId)))
    warrantiedItems = items.filter(i => i.productId && warrantiedIds.has(String(i.productId)))
  }
  return reply.view('warranty_add.pug', { order, orderCustomer, defaultPurchaseDate, availableItems, warrantiedItems, user: req.user })
})

// [Công dụng] Lưu phiếu bảo hành: kiểm tra sản phẩm thuộc đơn, mỗi sản phẩm/đơn chỉ 1 phiếu, tính ngày hết hạn, ghi lịch sử.
fastify.post('/warranties/add', { preHandler: staff }, async (req, reply) => {
  const { customerId, productId, purchaseDate, warrantyMonths, status, note, orderId } = req.body
  if (!orderId) return reply.status(400).send('❌ Phiếu bảo hành phải được tạo từ một đơn hàng')
  const months = Number(warrantyMonths) || 12
  const purchase = purchaseDate || new Date().toISOString().slice(0, 10)

  // Nếu tạo từ một đơn hàng, lấy đúng tên sản phẩm đã bán trong đơn (dữ liệu gốc, đáng tin
  // hơn việc tra lại kho vì sản phẩm trong kho có thể đã đổi tên/bị xóa sau khi bán).
  const resolvedProductId = productId ? normalizeObjectId(productId) : null
  const orderObjectId = normalizeObjectId(orderId)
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

  const owner = await resolveOwner(fastify.mongo.db, customerId, req.user.id)
  const warrantyCode = `BH-${Date.now().toString().slice(-6)}`

  await fastify.mongo.db.collection('warranties').insertOne({
    warrantyCode,
    customerId: normalizeObjectId(customerId),
    orderId: normalizeObjectId(orderId),
    productId: resolvedProductId,
    productName,
    purchaseDate: purchase,
    warrantyMonths: months,
    expiryDate: addMonths(purchase, months),
    status: status || 'Còn bảo hành',
    assignedTo: owner,
    note: note || '',
    createdAt: new Date()
  })

  await logActivity(fastify.mongo.db, {
    customerId,
    orderId: orderId || null,
    type: 'Bảo hành',
    note: `Tạo phiếu bảo hành ${warrantyCode} cho ${productName}`,
    userId: req.user.id
  })

  reply.redirect('/warranties')
})

// [Công dụng] Hiển thị form sửa phiếu bảo hành (kiểm tra quyền).
fastify.get('/warranties/edit/:id', { preHandler: staff }, async (req, reply) => {
  const warranty = await fastify.mongo.db.collection('warranties').findOne({ _id: new ObjectId(req.params.id) })
  if (!warranty) return reply.status(404).send('❌ Không tìm thấy phiếu bảo hành')
  if (!canActOnRecord(req, warranty)) return reply.status(403).send('❌ Bạn không có quyền sửa phiếu bảo hành này')
  const [customers, products] = await Promise.all([
    fastify.mongo.db.collection('customers').find().sort({ name: 1 }).toArray(),
    fastify.mongo.db.collection('products').find().sort({ name: 1 }).toArray()
  ])
  return reply.view('warranty_edit.pug', { warranty, customers, products, user: req.user })
})

// [Công dụng] Lưu sửa bảo hành: chống trùng sản phẩm trong cùng đơn, tính lại ngày hết hạn, ghi log khi đổi trạng thái.
fastify.post('/warranties/edit/:id', { preHandler: staff }, async (req, reply) => {
  const { customerId, productId, purchaseDate, warrantyMonths, status, note } = req.body
  const existing = await fastify.mongo.db.collection('warranties').findOne({ _id: new ObjectId(req.params.id) })
  if (!existing) return reply.status(404).send('❌ Không tìm thấy phiếu bảo hành')
  if (!canActOnRecord(req, existing)) return reply.status(403).send('❌ Bạn không có quyền sửa phiếu bảo hành này')
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: normalizeObjectId(productId) }) : null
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
  const owner = await resolveOwner(fastify.mongo.db, customerId, req.user.id)

  await fastify.mongo.db.collection('warranties').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: {
        customerId: normalizeObjectId(customerId),
        productId: product ? product._id : null,
        productName: product ? product.name : 'Chưa rõ sản phẩm',
        purchaseDate: purchase,
        warrantyMonths: months,
        expiryDate: addMonths(purchase, months),
        status: newStatus,
        assignedTo: owner,
        note: note || ''
      }
    }
  )

  if (existing && existing.status !== newStatus) {
    await logActivity(fastify.mongo.db, {
      customerId,
      orderId: existing.orderId,
      type: 'Bảo hành',
      note: `Cập nhật bảo hành ${existing.warrantyCode}: ${existing.status} → ${newStatus}`,
      userId: req.user.id
    })
  }

  reply.redirect('/warranties')
})

// [Công dụng] Xóa phiếu bảo hành (chỉ Admin).
fastify.get('/warranties/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  await fastify.mongo.db.collection('warranties').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/warranties')
})

// ================= CỔNG KHÁCH HÀNG (role = 'customer') =================
// Khách hàng chỉ XEM đơn hàng / bảo hành của CHÍNH MÌNH (lọc theo hồ sơ khách hàng gắn với tài khoản).
// Mọi truy vấn đều lấy customerId từ DB theo tài khoản đang đăng nhập, KHÔNG nhận từ URL/form
// => khách này không thể xem dữ liệu của khách khác.

// [Công dụng] Cổng khách: khách xem đơn của CHÍNH MÌNH (customerId lấy từ DB theo tài khoản, không nhận từ URL).
fastify.get('/my/orders', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const customer = await getMyCustomer(req)
  const orders = customer
    ? await fastify.mongo.db.collection('orders').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray()
    : []

  return reply.view('my_orders.pug', {
    user: req.user,
    customer,
    orders: orders.map(orderForCustomerView)
  })
})

// [Công dụng] Cổng khách: khách xem phiếu bảo hành của chính mình.
fastify.get('/my/warranties', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const customer = await getMyCustomer(req)
  const warranties = customer
    ? await fastify.mongo.db.collection('warranties').find({ customerId: customer._id }).sort({ purchaseDate: -1 }).toArray()
    : []

  return reply.view('my_warranties.pug', {
    user: req.user,
    customer,
    warranties: warranties.map(warrantyForCustomerView)
  })
})

// ================= KHIẾU NẠI KHÁCH HÀNG (COMPLAINTS) =================
// Luồng trạng thái:
//   Mới gửi -> Đã xác nhận -> Đang xử lý -> Hoàn thành -> Đã đóng
// - KHÁCH HÀNG: tạo khiếu nại; chỉ SỬA / XÓA được khi trạng thái còn "Mới gửi"
//   (nhân viên chưa xác nhận). Điều kiện nằm ngay trong câu lệnh update/delete nên
//   nếu nhân viên vừa bấm xác nhận thì thao tác của khách sẽ bị từ chối (không bị lệch).
// - NHÂN VIÊN PHỤ TRÁCH / ADMIN: nhận (khiếu nại mới hiện sẵn trong danh sách) -> xem ->
//   xác nhận -> xử lý -> hoàn thành -> đóng. Mỗi bước chỉ đi đúng thứ tự, ghi vào
//   "history" của khiếu nại và vào lịch sử chăm sóc (activities) của khách hàng.

// [Công dụng] Luồng trạng thái khiếu nại: Mới gửi -> Đã xác nhận -> Đang xử lý -> Hoàn thành -> Đã đóng; khách chỉ sửa/xóa khi còn 'Mới gửi'.
const COMPLAINT_STATUS = {
  NEW: 'Mới gửi',
  ACK: 'Đã xác nhận',
  PROCESSING: 'Đang xử lý',
  DONE: 'Hoàn thành',
  CLOSED: 'Đã đóng'
}
const COMPLAINT_STATUS_LIST = Object.values(COMPLAINT_STATUS)
// [Công dụng] Phân loại khiếu nại và giới hạn độ dài tiêu đề/nội dung/ghi chú xử lý.
const COMPLAINT_CATEGORIES = [
  'Chất lượng sản phẩm',
  'Bảo hành / sửa chữa',
  'Thái độ phục vụ',
  'Giao hàng',
  'Thanh toán / giá',
  'Khác'
]
const COMPLAINT_TITLE_MAX = 150
const COMPLAINT_CONTENT_MAX = 2000
const COMPLAINT_NOTE_MAX = 1000

// Các bước xử lý của nhân viên: mỗi bước chỉ chạy được khi khiếu nại đang ở đúng trạng thái "from"
// [Công dụng] Các bước xử lý của nhân viên; mỗi bước chỉ chạy được khi khiếu nại đang ở đúng trạng thái 'from' (đi đúng thứ tự).
const COMPLAINT_ACTIONS = {
  confirm: { from: COMPLAINT_STATUS.NEW, to: COMPLAINT_STATUS.ACK, label: 'Xác nhận khiếu nại', requireNote: false },
  process: { from: COMPLAINT_STATUS.ACK, to: COMPLAINT_STATUS.PROCESSING, label: 'Bắt đầu xử lý', requireNote: false },
  complete: { from: COMPLAINT_STATUS.PROCESSING, to: COMPLAINT_STATUS.DONE, label: 'Hoàn thành xử lý', requireNote: true },
  close: { from: COMPLAINT_STATUS.DONE, to: COMPLAINT_STATUS.CLOSED, label: 'Đóng khiếu nại', requireNote: false }
}

// [Công dụng] Định dạng ngày giờ kiểu Việt Nam, giá trị lỗi trả chuỗi rỗng.
function formatDateTime(value) {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('vi-VN')
}

// ---------- Giờ làm việc & tự động phản hồi khiếu nại ngoài giờ ----------
// Giờ hành chính 8h-18h, tính theo giờ Việt Nam (không phụ thuộc múi giờ của máy chủ).
// [Công dụng] Giờ làm việc 8h-18h theo giờ Việt Nam, không phụ thuộc múi giờ máy chủ.
const WORK_HOUR_START = 8
const WORK_HOUR_END = 18
const WORK_TIMEZONE = 'Asia/Ho_Chi_Minh'

// [Công dụng] Lấy giờ hiện tại theo múi giờ Việt Nam.
function getVietnamHour(date = new Date()) {
  const hour = new Intl.DateTimeFormat('en-GB', { timeZone: WORK_TIMEZONE, hour: 'numeric', hourCycle: 'h23' }).format(date)
  return Number(hour)
}

// Trả về nội dung tự động phản hồi nếu khiếu nại gửi NGOÀI giờ làm việc, ngược lại trả về null.
// [Công dụng] Trả nội dung tự động phản hồi nếu khiếu nại gửi NGOÀI giờ làm việc, trong giờ thì trả null.
function getAfterHoursReply(date = new Date()) {
  const hour = getVietnamHour(date)
  if (hour >= WORK_HOUR_START && hour < WORK_HOUR_END) return null
  const when = hour < WORK_HOUR_START ? 'hôm nay' : 'ngày mai'
  return `Chúng tôi đã nhận khiếu nại của bạn. Do khiếu nại được gửi ngoài giờ làm việc (${WORK_HOUR_START}h–${WORK_HOUR_END}h) nên khiếu nại sẽ được phản hồi trong giờ làm việc ${when}. Xin lỗi quý khách vì sự bất tiện này.`
}

// Nhân viên thấy khiếu nại của khách mình phụ trách + khiếu nại chưa có người phụ trách
// (để có người nhận). Admin thấy tất cả.
// [Công dụng] Bộ lọc khiếu nại nhân viên được thấy: của khách mình phụ trách + khiếu nại chưa có người nhận; admin thấy tất cả.
function complaintStaffFilter(req) {
  if (req.user.role === 'admin') return {}
  return { $or: [{ assignedTo: normalizeObjectId(req.user.id) }, { assignedTo: null }] }
}

// [Công dụng] Kiểm tra nhân viên có quyền xử lý khiếu nại này không.
function canStaffAccessComplaint(req, complaint) {
  if (req.user.role === 'admin') return true
  return !complaint.assignedTo || complaint.assignedTo.toString() === String(req.user.id)
}

// [Công dụng] Chuẩn bị dữ liệu 1 khiếu nại để hiển thị (mã đơn, ngày giờ, lịch sử xử lý).
function complaintView(c, orderCode) {
  return {
    ...c,
    orderCode: orderCode || '',
    createdAtText: formatDateTime(c.createdAt),
    updatedAtText: formatDateTime(c.updatedAt),
    history: (c.history || []).map(h => ({ ...h, atText: formatDateTime(h.at) }))
  }
}

// [Công dụng] Gắn mã đơn hàng liên quan vào danh sách khiếu nại để hiển thị.
async function complaintsWithOrderCode(db, complaints) {
  const orderIds = [...new Set(complaints.filter(c => c.orderId).map(c => String(c.orderId)))]
    .map(id => new ObjectId(id))
  const orders = orderIds.length
    ? await db.collection('orders').find({ _id: { $in: orderIds } }, { projection: { orderCode: 1 } }).toArray()
    : []
  const codeById = new Map(orders.map(o => [o._id.toString(), o.orderCode]))
  return complaints.map(c => complaintView(c, c.orderId ? codeById.get(String(c.orderId)) : ''))
}

// Đơn hàng đã xác nhận của khách (để khách chọn đơn liên quan khi khiếu nại)
// [Công dụng] Lấy đơn đã xác nhận của khách để khách chọn đơn liên quan khi khiếu nại.
async function getComplaintOrderOptions(db, customer) {
  const orders = await db.collection('orders')
    .find({ customerId: customer._id, status: 'confirmed' })
    .sort({ createdAt: -1 }).toArray()
  return orders.map(o => ({
    _id: o._id,
    label: `${o.orderCode} - ${(o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')}`
  }))
}

// Đọc + kiểm tra dữ liệu form của khách. Trả về { data } hoặc { error, form }.
// [Công dụng] Đọc và kiểm tra dữ liệu form khiếu nại (độ dài, đơn hàng phải là của chính khách).
async function parseComplaintForm(db, customer, body) {
  const form = {
    category: COMPLAINT_CATEGORIES.includes(body.category) ? body.category : 'Khác',
    orderId: String(body.orderId || ''),
    title: String(body.title || '').trim(),
    content: String(body.content || '').trim()
  }
  if (!form.title) return { error: 'Vui lòng nhập tiêu đề khiếu nại!', form }
  if (form.title.length > COMPLAINT_TITLE_MAX) return { error: `Tiêu đề tối đa ${COMPLAINT_TITLE_MAX} ký tự!`, form }
  if (!form.content) return { error: 'Vui lòng mô tả nội dung khiếu nại!', form }
  if (form.content.length > COMPLAINT_CONTENT_MAX) return { error: `Nội dung tối đa ${COMPLAINT_CONTENT_MAX} ký tự!`, form }

  // Đơn hàng liên quan (không bắt buộc) phải là đơn của CHÍNH khách này
  let orderId = null
  if (form.orderId) {
    const oid = normalizeObjectId(form.orderId)
    const order = oid ? await db.collection('orders').findOne({ _id: oid, customerId: customer._id }) : null
    if (!order) return { error: 'Đơn hàng được chọn không hợp lệ!', form }
    orderId = order._id
  }
  return { data: { category: form.category, orderId, title: form.title, content: form.content } }
}

// ---------- PHÍA KHÁCH HÀNG ----------
// [Công dụng] Thông báo lỗi khi tài khoản chưa liên kết hồ sơ khách. Tiếp theo là các route phía KHÁCH HÀNG của khiếu nại.
const NO_CUSTOMER_MSG = '❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.'

// [Công dụng] Danh sách khiếu nại của khách.
fastify.get('/my/complaints', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await getMyCustomer(req)
  const complaints = customer
    ? await db.collection('complaints').find({ customerId: customer._id }).sort({ createdAt: -1 }).toArray()
    : []
  return reply.view('complaints.pug', {
    user: req.user,
    customer,
    complaints: await complaintsWithOrderCode(db, complaints),
    NEW_STATUS: COMPLAINT_STATUS.NEW
  })
})

// [Công dụng] Hiển thị form gửi khiếu nại.
fastify.get('/my/complaints/add', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const customer = await getMyCustomer(req)
  if (!customer) return reply.status(404).send(NO_CUSTOMER_MSG)
  return reply.view('complaint_form.pug', {
    user: req.user, isEdit: false, complaint: null, error: null, form: {},
    categories: COMPLAINT_CATEGORIES,
    orders: await getComplaintOrderOptions(fastify.mongo.db, customer),
    titleMax: COMPLAINT_TITLE_MAX, contentMax: COMPLAINT_CONTENT_MAX
  })
})

// [Công dụng] Khách gửi khiếu nại; ngoài giờ làm việc hệ thống tự phản hồi, giao cho nhân viên phụ trách và ghi lịch sử.
fastify.post('/my/complaints/add', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await getMyCustomer(req)
  if (!customer) return reply.status(404).send(NO_CUSTOMER_MSG)

  const parsed = await parseComplaintForm(db, customer, req.body || {})
  if (parsed.error) {
    return reply.view('complaint_form.pug', {
      user: req.user, isEdit: false, complaint: null, error: parsed.error, form: parsed.form,
      categories: COMPLAINT_CATEGORIES,
      orders: await getComplaintOrderOptions(db, customer),
      titleMax: COMPLAINT_TITLE_MAX, contentMax: COMPLAINT_CONTENT_MAX
    })
  }

  const now = new Date()
  const complaintCode = `KN-${Date.now().toString().slice(-6)}`
  // Gửi ngoài giờ làm việc (8h-18h): hệ thống tự động báo cho khách ngay sau khi gửi
  const autoReply = getAfterHoursReply(now)
  const history = [{ status: COMPLAINT_STATUS.NEW, note: 'Khách hàng gửi khiếu nại', byName: customer.name, byRole: 'customer', at: now }]
  if (autoReply) {
    history.push({ status: COMPLAINT_STATUS.NEW, note: autoReply, byName: 'Hệ thống', byRole: 'system', at: now })
  }
  const result = await db.collection('complaints').insertOne({
    complaintCode,
    customerId: customer._id,
    ...parsed.data,
    status: COMPLAINT_STATUS.NEW,
    // Giao cho nhân viên đang phụ trách khách; chưa có thì để trống cho nhân viên nào nhận cũng được
    assignedTo: customer.assignedTo || null,
    afterHours: !!autoReply,
    history,
    createdAt: now,
    updatedAt: now
  })

  await logActivity(db, {
    customerId: customer._id,
    orderId: parsed.data.orderId,
    type: 'Khiếu nại',
    note: `Khách hàng gửi khiếu nại ${complaintCode}: ${parsed.data.title}`,
    userId: req.user.id
  })
  reply.redirect(`/my/complaints/${result.insertedId}${autoReply ? '?notice=afterhours' : ''}`)
})

// Lấy khiếu nại của CHÍNH khách đang đăng nhập (customerId lấy từ DB, không nhận từ URL/form)
// [Công dụng] Lấy khiếu nại của CHÍNH khách đang đăng nhập (chặn xem khiếu nại của người khác).
async function findMyComplaint(req) {
  const customer = await getMyCustomer(req)
  const id = normalizeObjectId(req.params.id)
  if (!customer || !id) return { customer, complaint: null }
  const complaint = await fastify.mongo.db.collection('complaints').findOne({ _id: id, customerId: customer._id })
  return { customer, complaint }
}

// [Công dụng] Hiển thị form sửa khiếu nại (chỉ khi còn 'Mới gửi').
fastify.get('/my/complaints/edit/:id', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const { customer, complaint } = await findMyComplaint(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (complaint.status !== COMPLAINT_STATUS.NEW) {
    return reply.status(403).send('❌ Nhân viên đã xác nhận khiếu nại này nên không thể sửa nữa')
  }
  return reply.view('complaint_form.pug', {
    user: req.user, isEdit: true, complaint, error: null,
    form: {
      category: complaint.category, orderId: complaint.orderId ? String(complaint.orderId) : '',
      title: complaint.title, content: complaint.content
    },
    categories: COMPLAINT_CATEGORIES,
    orders: await getComplaintOrderOptions(fastify.mongo.db, customer),
    titleMax: COMPLAINT_TITLE_MAX, contentMax: COMPLAINT_CONTENT_MAX
  })
})

// [Công dụng] Lưu sửa khiếu nại; điều kiện trạng thái nằm trong câu lệnh update để chống lệch khi nhân viên vừa xác nhận.
fastify.post('/my/complaints/edit/:id', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const { customer, complaint } = await findMyComplaint(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')

  const parsed = await parseComplaintForm(db, customer, req.body || {})
  if (parsed.error) {
    return reply.view('complaint_form.pug', {
      user: req.user, isEdit: true, complaint, error: parsed.error, form: parsed.form,
      categories: COMPLAINT_CATEGORIES,
      orders: await getComplaintOrderOptions(db, customer),
      titleMax: COMPLAINT_TITLE_MAX, contentMax: COMPLAINT_CONTENT_MAX
    })
  }

  // Điều kiện status = "Mới gửi" nằm trong chính câu lệnh update (chống lệch khi NV vừa xác nhận)
  const now = new Date()
  const result = await db.collection('complaints').updateOne(
    { _id: complaint._id, customerId: customer._id, status: COMPLAINT_STATUS.NEW },
    {
      $set: { ...parsed.data, updatedAt: now },
      $push: { history: { status: COMPLAINT_STATUS.NEW, note: 'Khách hàng chỉnh sửa nội dung khiếu nại', byName: customer.name, byRole: 'customer', at: now } }
    }
  )
  if (result.matchedCount === 0) {
    return reply.status(409).send('❌ Nhân viên vừa xác nhận khiếu nại này nên không thể sửa nữa')
  }

  await logActivity(db, {
    customerId: customer._id, orderId: parsed.data.orderId, type: 'Khiếu nại',
    note: `Khách hàng sửa khiếu nại ${complaint.complaintCode}`, userId: req.user.id
  })
  reply.redirect(`/my/complaints/${complaint._id}`)
})

// [Công dụng] Khách xóa khiếu nại (chỉ khi nhân viên chưa xác nhận).
fastify.post('/my/complaints/delete/:id', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const { customer, complaint } = await findMyComplaint(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')

  const result = await db.collection('complaints').deleteOne({
    _id: complaint._id, customerId: customer._id, status: COMPLAINT_STATUS.NEW
  })
  if (result.deletedCount === 0) {
    return reply.status(409).send('❌ Nhân viên đã xác nhận khiếu nại này nên không thể xóa')
  }

  await logActivity(db, {
    customerId: customer._id, orderId: complaint.orderId, type: 'Khiếu nại',
    note: `Khách hàng đã xóa khiếu nại ${complaint.complaintCode} (${complaint.title})`, userId: req.user.id
  })
  reply.redirect('/my/complaints')
})

// [Công dụng] Chi tiết khiếu nại phía khách, kèm thông báo tự động nếu gửi ngoài giờ.
fastify.get('/my/complaints/:id', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const { customer, complaint } = await findMyComplaint(req)
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  const [view] = await complaintsWithOrderCode(fastify.mongo.db, [complaint])
  // Vừa gửi ngoài giờ làm việc: hiện thông báo tự động ngay đầu trang
  const afterHoursNotice = req.query.notice === 'afterhours' && complaint.afterHours
    ? ((complaint.history || []).find(h => h.byRole === 'system') || {}).note || ''
    : ''
  return reply.view('complaint_detail.pug', {
    user: req.user, customer, complaint: view, canModify: complaint.status === COMPLAINT_STATUS.NEW, afterHoursNotice
  })
})

// ---------- PHÍA NHÂN VIÊN PHỤ TRÁCH / ADMIN ----------
// [Công dụng] Danh sách khiếu nại phía nhân viên/admin, lọc theo trạng thái kèm số đếm.
fastify.get('/complaints', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const scope = complaintStaffFilter(req)
  const statusFilter = COMPLAINT_STATUS_LIST.includes(req.query.status) ? req.query.status : ''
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

  const view = (await complaintsWithOrderCode(db, complaints)).map(c => ({
    ...c,
    customerName: c.customerId ? (customerNameById.get(c.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ'
  }))

  return reply.view('complaints.pug', {
    user: req.user, complaints: view, statusFilter, counts, statuses: COMPLAINT_STATUS_LIST
  })
})

// [Công dụng] Chi tiết khiếu nại phía nhân viên và bước xử lý tiếp theo hợp lệ.
fastify.get('/complaints/detail/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = normalizeObjectId(req.params.id)
  const complaint = id ? await db.collection('complaints').findOne({ _id: id }) : null
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (!canStaffAccessComplaint(req, complaint)) {
    return reply.status(403).send('❌ Bạn không có quyền xem khiếu nại này')
  }

  const [customer, assignedStaff] = await Promise.all([
    complaint.customerId ? db.collection('customers').findOne({ _id: complaint.customerId }) : null,
    complaint.assignedTo ? db.collection('users').findOne({ _id: complaint.assignedTo }) : null
  ])
  const [view] = await complaintsWithOrderCode(db, [complaint])

  // Bước tiếp theo hợp lệ ứng với trạng thái hiện tại (null khi đã đóng)
  const entry = Object.entries(COMPLAINT_ACTIONS).find(([, rule]) => rule.from === complaint.status)
  const nextAction = entry ? { key: entry[0], ...entry[1] } : null

  return reply.view('complaint_detail.pug', {
    user: req.user,
    complaint: view,
    customer,
    assignedStaffName: assignedStaff ? (assignedStaff.name || assignedStaff.username) : 'Chưa phân công',
    nextAction,
    noteMax: COMPLAINT_NOTE_MAX
  })
})

// Một route xử lý cả 4 bước: confirm | process | complete | close
// [Công dụng] Một route xử lý cả 4 bước (confirm | process | complete | close): kiểm tra thứ tự, bắt buộc nhập kết quả khi hoàn thành, ghi lịch sử.
fastify.post('/complaints/:id/:action', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const rule = COMPLAINT_ACTIONS[req.params.action]
  if (!rule) return reply.status(404).send('❌ Thao tác không hợp lệ')

  const id = normalizeObjectId(req.params.id)
  const complaint = id ? await db.collection('complaints').findOne({ _id: id }) : null
  if (!complaint) return reply.status(404).send('❌ Không tìm thấy khiếu nại')
  if (!canStaffAccessComplaint(req, complaint)) {
    return reply.status(403).send('❌ Bạn không có quyền xử lý khiếu nại này')
  }

  const note = String((req.body && req.body.note) || '').trim().slice(0, COMPLAINT_NOTE_MAX)
  if (rule.requireNote && !note) {
    return reply.status(400).send('❌ Vui lòng nhập kết quả xử lý trước khi hoàn thành khiếu nại')
  }

  const now = new Date()
  const set = { status: rule.to, updatedAt: now }
  if (req.params.action === 'confirm') {
    set.acknowledgedAt = now
    set.acknowledgedBy = normalizeObjectId(req.user.id)
    // Khiếu nại chưa có người phụ trách -> người xác nhận nhận luôn
    if (!complaint.assignedTo) set.assignedTo = normalizeObjectId(req.user.id)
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

  await logActivity(db, {
    customerId: complaint.customerId, orderId: complaint.orderId, type: 'Khiếu nại',
    note: `Khiếu nại ${complaint.complaintCode}: ${complaint.status} → ${rule.to}${note ? ` (${note})` : ''}`,
    userId: req.user.id
  })
  reply.redirect(`/complaints/detail/${complaint._id}`)
})

// ================= THÔNG BÁO TỚI KHÁCH HÀNG (ANNOUNCEMENTS) =================
// Admin / Nhân viên soạn thông báo (chương trình tri ân, khuyến mãi, sản phẩm mới...) và gửi
// tới khách hàng. Dữ liệu gồm 2 collection:
//   - announcements:           nội dung thông báo (1 bản ghi / lần gửi)
//   - announcement_recipients: mỗi khách nhận 1 bản ghi (readAt = null khi chưa đọc), nhờ vậy
//                              khách thấy "chưa đọc" và người gửi thống kê được số khách đã đọc.
// Phạm vi gửi (do SERVER ép theo vai trò, không tin dữ liệu từ form):
//   - Admin:     toàn bộ khách hàng.
//   - Nhân viên: chỉ khách hàng do mình phụ trách.
// Chỉ khách hàng ĐÃ CÓ TÀI KHOẢN đăng nhập (customers.userId) mới nhận được thông báo.

// [Công dụng] Cấu hình thông báo gửi khách (tri ân, khuyến mãi, sản phẩm mới...): loại, đối tượng nhận, giới hạn độ dài. Phạm vi gửi do SERVER ép theo vai trò; chỉ khách đã có tài khoản mới nhận được.
const ANNOUNCEMENT_TYPES = ['Chương trình tri ân', 'Khuyến mãi', 'Sản phẩm mới', 'Thông báo chung']
const ANNOUNCEMENT_AUDIENCES = ['all', 'birthday'] // all = toàn bộ trong phạm vi quyền | birthday = sinh nhật tháng này
const ANNOUNCEMENT_TITLE_MAX = 150
const ANNOUNCEMENT_CONTENT_MAX = 3000

// [Công dụng] Tạo index cho bảng người nhận thông báo (mỗi khách chỉ 1 bản ghi / thông báo, truy vấn nhanh).
async function ensureAnnouncementIndexes() {
  try {
    const col = fastify.mongo.db.collection('announcement_recipients')
    // Mỗi khách chỉ nhận 1 bản ghi cho mỗi thông báo
    await col.createIndex({ announcementId: 1, customerId: 1 }, { unique: true })
    await col.createIndex({ customerId: 1, createdAt: -1 })
  } catch (err) {
    fastify.log.error(err)
  }
}

// Số thông báo chưa đọc của khách (hiển thị trên menu bên trái, nạp trong hook reply.view)
// [Công dụng] Đếm thông báo chưa đọc của khách để hiện huy hiệu trên menu.
async function getUnreadAnnouncementCount(userId) {
  try {
    const db = fastify.mongo.db
    const id = normalizeObjectId(userId)
    if (!id) return 0
    const customer = await db.collection('customers').findOne({ userId: id }, { projection: { _id: 1 } })
    if (!customer) return 0
    return await db.collection('announcement_recipients').countDocuments({ customerId: customer._id, readAt: null })
  } catch (err) {
    fastify.log.error(err)
    return 0 // lỗi truy vấn không được làm hỏng cả trang
  }
}

// [Công dụng] Tạo chữ mô tả đối tượng nhận thông báo theo vai trò người gửi.
function announcementAudienceText(req, audience) {
  const scope = req.user.role === 'admin' ? 'Tất cả khách hàng' : 'Khách hàng tôi phụ trách'
  return audience === 'birthday' ? `${scope} có sinh nhật tháng ${new Date().getMonth() + 1}` : scope
}

// [Công dụng] Dữ liệu dùng chung cho form soạn thông báo.
function announcementFormData(req, form, error) {
  return {
    user: req.user,
    error: error || null,
    form: form || {},
    types: ANNOUNCEMENT_TYPES,
    audienceOptions: [
      { value: 'all', label: announcementAudienceText(req, 'all') },
      { value: 'birthday', label: announcementAudienceText(req, 'birthday') }
    ],
    titleMax: ANNOUNCEMENT_TITLE_MAX,
    contentMax: ANNOUNCEMENT_CONTENT_MAX,
    minDate: toLocalDateString(new Date())
  }
}

// [Công dụng] Chuẩn bị dữ liệu 1 thông báo để hiển thị (ngày giờ, hạn áp dụng, đã hết hạn chưa).
function announcementView(a) {
  return {
    ...a,
    createdAtText: formatDateTime(a.createdAt),
    validUntilText: a.validUntil ? formatDate(a.validUntil) : '',
    expired: !!a.validUntil && a.validUntil < toLocalDateString(new Date())
  }
}

// Admin xem/xóa mọi thông báo; nhân viên chỉ thao tác trên thông báo do chính mình gửi
// [Công dụng] Admin quản lý mọi thông báo; nhân viên chỉ thông báo do chính mình gửi.
function canManageAnnouncement(req, announcement) {
  if (req.user.role === 'admin') return true
  return !!announcement.createdBy && announcement.createdBy.toString() === String(req.user.id)
}

// ---------- PHÍA NHÂN VIÊN / ADMIN ----------
// [Công dụng] Danh sách thông báo đã gửi kèm thống kê số khách đã nhận/đã đọc.
fastify.get('/announcements', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const filter = req.user.role === 'admin' ? {} : { createdBy: normalizeObjectId(req.user.id) }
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
      return { ...announcementView(a), total: stat ? stat.total : 0, readCount: stat ? stat.read : 0 }
    })
  })
})

// [Công dụng] Hiển thị form soạn thông báo.
fastify.get('/announcements/add', { preHandler: staff }, async (req, reply) => {
  return reply.view('announcement_form.pug', announcementFormData(req, { type: ANNOUNCEMENT_TYPES[0], audience: 'all' }))
})

// [Công dụng] Gửi thông báo: kiểm tra dữ liệu, xác định khách nhận theo phạm vi quyền, tạo bản ghi người nhận và ghi lịch sử lên hồ sơ từng khách.
fastify.post('/announcements/add', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const form = {
    type: ANNOUNCEMENT_TYPES.includes(body.type) ? body.type : ANNOUNCEMENT_TYPES[0],
    audience: ANNOUNCEMENT_AUDIENCES.includes(body.audience) ? body.audience : 'all',
    title: String(body.title || '').trim(),
    content: String(body.content || '').trim(),
    validUntil: String(body.validUntil || '').trim()
  }
  const fail = message => reply.view('announcement_form.pug', announcementFormData(req, form, message))

  if (!form.title) return fail('Vui lòng nhập tiêu đề thông báo!')
  if (form.title.length > ANNOUNCEMENT_TITLE_MAX) return fail(`Tiêu đề tối đa ${ANNOUNCEMENT_TITLE_MAX} ký tự!`)
  if (!form.content) return fail('Vui lòng nhập nội dung thông báo!')
  if (form.content.length > ANNOUNCEMENT_CONTENT_MAX) return fail(`Nội dung tối đa ${ANNOUNCEMENT_CONTENT_MAX} ký tự!`)
  if (form.validUntil) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.validUntil)) return fail('Hạn áp dụng không hợp lệ!')
    if (form.validUntil < toLocalDateString(new Date())) return fail('Hạn áp dụng không được nằm trong quá khứ!')
  }

  // Xác định khách nhận: phạm vi theo vai trò (admin: tất cả, nhân viên: khách mình phụ trách)
  const scopedCustomers = await db.collection('customers').find({ ...scopeFilter(req, 'assignedTo') }).toArray()
  const targets = form.audience === 'birthday'
    ? scopedCustomers.filter(c => isBirthdayThisMonth(c.birthDate))
    : scopedCustomers
  const receivers = targets.filter(c => c.userId)
  const skippedNoAccount = targets.length - receivers.length

  if (receivers.length === 0) {
    return fail(targets.length === 0
      ? 'Không có khách hàng nào thuộc đối tượng nhận này!'
      : `Có ${targets.length} khách hàng thuộc đối tượng này nhưng chưa ai có tài khoản đăng nhập nên chưa thể nhận thông báo.`)
  }

  const now = new Date()
  const { insertedId } = await db.collection('announcements').insertOne({
    title: form.title,
    content: form.content,
    type: form.type,
    audience: form.audience,
    audienceText: announcementAudienceText(req, form.audience),
    validUntil: form.validUntil || '',
    recipientCount: receivers.length,
    skippedNoAccount,
    createdBy: normalizeObjectId(req.user.id),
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
    createdBy: normalizeObjectId(req.user.id),
    createdAt: now
  })))

  reply.redirect(`/announcements/detail/${insertedId}`)
})

// [Công dụng] Chi tiết thông báo và danh sách khách đã đọc/chưa đọc.
fastify.get('/announcements/detail/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = normalizeObjectId(req.params.id)
  const announcement = id ? await db.collection('announcements').findOne({ _id: id }) : null
  if (!announcement) return reply.status(404).send('❌ Không tìm thấy thông báo')
  if (!canManageAnnouncement(req, announcement)) {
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
      readAtText: formatDateTime(r.readAt)
    }
  }).sort((a, b) => Number(a.isRead) - Number(b.isRead) || a.customerName.localeCompare(b.customerName, 'vi'))

  return reply.view('announcement_detail.pug', {
    user: req.user,
    announcement: announcementView(announcement),
    recipients: recipientsView,
    readCount: recipientsView.filter(r => r.isRead).length
  })
})

// Thu hồi (xóa) thông báo: khách sẽ không còn thấy thông báo này nữa
// [Công dụng] Thu hồi (xóa) thông báo, khách không còn thấy nữa.
fastify.post('/announcements/delete/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const id = normalizeObjectId(req.params.id)
  const announcement = id ? await db.collection('announcements').findOne({ _id: id }) : null
  if (!announcement) return reply.status(404).send('❌ Không tìm thấy thông báo')
  if (!canManageAnnouncement(req, announcement)) {
    return reply.status(403).send('❌ Bạn chỉ xóa được thông báo do chính mình gửi')
  }

  await db.collection('announcement_recipients').deleteMany({ announcementId: id })
  await db.collection('announcements').deleteOne({ _id: id })
  reply.redirect('/announcements')
})

// ---------- PHÍA KHÁCH HÀNG ----------
// [Công dụng] Danh sách thông báo của khách.
fastify.get('/my/announcements', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await getMyCustomer(req)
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
      return a ? { ...announcementView(a), isRead: !!r.readAt } : null
    })
    .filter(Boolean)

  return reply.view('announcements.pug', { user: req.user, customer, announcements: items })
})

// Mở thông báo = đánh dấu đã đọc. Chỉ xem được thông báo ĐÃ GỬI CHO CHÍNH MÌNH (kiểm tra qua bản ghi recipient).
// [Công dụng] Khách mở thông báo = đánh dấu đã đọc; chỉ xem được thông báo đã gửi cho chính mình.
fastify.get('/my/announcements/:id', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const db = fastify.mongo.db
  const customer = await getMyCustomer(req)
  const id = normalizeObjectId(req.params.id)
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
    announcement: announcementView(announcement)
  })
})

// ================= THÔNG TIN TÀI KHOẢN (PROFILE) =================
// [Công dụng] Trang thông tin tài khoản: khách thấy hồ sơ + số đơn/bảo hành; nhân viên thấy số khách và đơn mình phụ trách.
fastify.get('/profile', { preHandler: [auth] }, async (req, reply) => {
  const account = await fastify.mongo.db.collection('users').findOne({ _id: new ObjectId(req.user.id) })

  // Khách hàng: hiển thị hồ sơ khách hàng + số đơn / số phiếu bảo hành của mình
  if (req.user.role === 'customer') {
    const customer = await getMyCustomer(req)
    const [myOrderCount, myWarrantyCount] = customer
      ? await Promise.all([
          fastify.mongo.db.collection('orders').countDocuments({ customerId: customer._id }),
          fastify.mongo.db.collection('warranties').countDocuments({ customerId: customer._id })
        ])
      : [0, 0]
    return reply.view('profile.pug', { user: req.user, account, customer, myOrderCount, myWarrantyCount })
  }

  const myCustomerCount = await fastify.mongo.db.collection('customers').countDocuments({ assignedTo: new ObjectId(req.user.id) })
  const myOrderCount = await fastify.mongo.db.collection('orders').countDocuments({ assignedTo: new ObjectId(req.user.id), status: 'open' })
  return reply.view('profile.pug', { user: req.user, account, myCustomerCount, myOrderCount })
})

// Khách hàng tự cập nhật thông tin liên hệ của mình
// [Công dụng] Form khách tự cập nhật thông tin liên hệ.
fastify.get('/profile/edit', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const customer = await getMyCustomer(req)
  if (!customer) {
    return reply.status(404).send('❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.')
  }
  return reply.view('profile_edit.pug', { user: req.user, customer, error: null })
})

// [Công dụng] Lưu thông tin liên hệ của khách (không sửa mã KH, người phụ trách, ghi chú nội bộ), đồng bộ lịch sinh nhật và cấp lại token để tên hiển thị cập nhật ngay.
fastify.post('/profile/edit', { preHandler: [auth, customerOnly] }, async (req, reply) => {
  const customer = await getMyCustomer(req)
  if (!customer) {
    return reply.status(404).send('❌ Tài khoản chưa được liên kết với hồ sơ khách hàng. Vui lòng liên hệ cửa hàng.')
  }

  const body = req.body || {}
  const name = String(body.name || '').trim()
  const phone = String(body.phone || '').trim()
  const email = String(body.email || '').trim()
  const address = String(body.address || '').trim()
  const birthDate = String(body.birthDate || '').trim()

  if (!name) {
    return reply.view('profile_edit.pug', {
      user: req.user,
      customer: { ...customer, name, phone, email, address, birthDate },
      error: 'Họ và tên không được để trống!'
    })
  }

  // Khách hàng chỉ sửa được thông tin liên hệ; mã KH, người phụ trách, ghi chú nội bộ do cửa hàng quản lý
  await fastify.mongo.db.collection('customers').updateOne(
    { _id: customer._id },
    { $set: { name, phone, email, address, birthDate } }
  )
  await syncCustomerBirthdayReminder(customer._id)
  await fastify.mongo.db.collection('users').updateOne(
    { _id: normalizeObjectId(req.user.id) },
    { $set: { name, phone } }
  )

  // Cấp lại token để tên hiển thị trên thanh trên cùng cập nhật ngay
  const token = fastify.jwt.sign({
    id: req.user.id,
    username: req.user.username,
    role: req.user.role,
    name
  })

  reply.setCookie('token', token, {
    path: '/',
    httpOnly: true,
    maxAge: 3600 * 24
  }).redirect('/profile')
})

// ================= ĐỔI MẬT KHẨU =================
// [Công dụng] Hiển thị form đổi mật khẩu.
fastify.get('/change-password', { preHandler: [auth] }, async (req, reply) => {
  return reply.view('change_password.pug', { user: req.user, error: null, success: null })
})

// [Công dụng] Đổi mật khẩu: kiểm tra mật khẩu cũ, mã hóa mật khẩu mới bằng bcrypt rồi đăng xuất để đăng nhập lại.
fastify.post('/change-password', { preHandler: [auth] }, async (req, reply) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body

    if (!currentPassword || !newPassword || !confirmPassword) {
      return reply.view('change_password.pug', { user: req.user, error: 'Vui lòng nhập đầy đủ thông tin!', success: null })
    }
    if (newPassword !== confirmPassword) {
      return reply.view('change_password.pug', { user: req.user, error: 'Mật khẩu xác nhận không khớp!', success: null })
    }

    const user = await fastify.mongo.db.collection('users').findOne({ _id: new ObjectId(req.user.id) })
    if (!user) {
      return reply.view('change_password.pug', { user: req.user, error: 'Không tìm thấy tài khoản!', success: null })
    }

    const match = await bcrypt.compare(currentPassword, user.password)
    if (!match) {
      return reply.view('change_password.pug', { user: req.user, error: 'Mật khẩu hiện tại không đúng!', success: null })
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10)
    await fastify.mongo.db.collection('users').updateOne({ _id: user._id }, { $set: { password: hashedPassword } })

    return reply.clearCookie('token').redirect('/login')
  } catch (err) {
    fastify.log.error(err)
    return reply.view('change_password.pug', { user: req.user, error: '❌ Đã xảy ra lỗi hệ thống!', success: null })
  }
})


// ================= BÀN GIAO KHÁCH HÀNG (NHÂN VIÊN CHUYÊN QUẢN -> NHÂN VIÊN CHĂM SÓC PHỤ) =================
// Nhân viên chăm sóc phụ được đặt ở cấp NHÂN VIÊN:
//   - users.backupStaffId     : mỗi nhân viên có đúng 1 người phụ, thay thế cho TẤT CẢ khách mình chuyên quản
//                               (1 người có thể là phụ của nhiều nhân viên; 2 người là phụ của nhau được phép, admin sẽ thấy cảnh báo)
//   - customers.assignedTo    : nhân viên chuyên quản hiện tại
//   - customers.returnToStaffId: chủ cũ đang nghỉ phép; khi họ đi làm lại, tạo yêu cầu "Đi làm lại" để trả khách về
//
// Quy trình bàn giao (admin xét duyệt, KHÔNG tự bàn giao):
//   1. Nhân viên (hoặc admin) gửi yêu cầu bàn giao (chọn khách, lý do Nghỉ phép / Nghỉ việc / Đi làm lại).
//   2. Admin xem và Duyệt hoặc Từ chối.
//   3. Khi duyệt: Nghỉ phép / Nghỉ việc -> khách chuyển cho nhân viên phụ của người bàn giao; đơn hàng, bảo hành,
//      khiếu nại chưa đóng và lịch nhắc chưa xong đi theo người mới. Mọi lần bàn giao được ghi vào "handover_logs".
//   - Nghỉ phép: ghi nhớ chủ cũ trong returnToStaffId.
//   - Đi làm lại: khách trả về đúng chủ cũ (returnToStaffId).
//   - Nghỉ việc: người cũ rời khỏi hồ sơ khách.

// [Công dụng] Quy trình BÀN GIAO khách khi nhân viên nghỉ phép/nghỉ việc/đi làm lại: gửi yêu cầu -> admin duyệt/từ chối -> khách chuyển cho nhân viên phụ; mọi lần bàn giao ghi vào handover_logs.
const HANDOVER_STATUS = { PENDING: 'Chờ duyệt', APPROVED: 'Đã duyệt', REJECTED: 'Từ chối', CANCELED: 'Đã hủy' }
const HANDOVER_STATUS_LIST = Object.values(HANDOVER_STATUS)
const HANDOVER_REASONS = ['Nghỉ phép', 'Nghỉ việc', 'Đi làm lại']
const HANDOVER_RETURN = 'Đi làm lại'

// ---- Trạng thái làm việc của nhân viên (users.availability) ----
// 'available' = đang làm việc (mặc định khi chưa có trường này), 'on_leave' = tạm vắng.
// Chỉ nhân viên đang làm việc mới được nhận khách bàn giao; nếu cả chuyên quản và người phụ đều vắng
// thì khách về "kho chờ admin phân công" (customers.pendingReassign = true, assignedTo = null).
// [Công dụng] Trạng thái làm việc của nhân viên (đang làm / tạm vắng) và tên 'kho chờ admin phân công' cho khách không có ai nhận.
const STAFF_AVAILABLE = 'available'
const STAFF_AWAY = 'on_leave'
const POOL_NAME = 'Chờ admin phân công'
const POOL_FIELDS_UNSET = { pendingReassign: '', pendingReassignAt: '', pendingReassignReason: '' }

// [Công dụng] Kiểm tra nhân viên có đang làm việc không (mặc định là có).
function isStaffAvailable(account) {
  return !!account && account.availability !== STAFF_AWAY
}

// [Công dụng] Đặt trạng thái làm việc (tạm vắng kèm ngày nghỉ / đi làm lại).
async function setStaffAvailability(db, staffId, status, extra = {}) {
  const id = normalizeObjectId(staffId)
  if (!id) return
  if (status === STAFF_AWAY) {
    await db.collection('users').updateOne({ _id: id }, {
      $set: { availability: STAFF_AWAY, leaveFrom: extra.leaveFrom || '', leaveTo: extra.leaveTo || '', availabilityAt: new Date() }
    })
  } else {
    await db.collection('users').updateOne({ _id: id }, {
      $set: { availability: STAFF_AVAILABLE, availabilityAt: new Date() },
      $unset: { leaveFrom: '', leaveTo: '' }
    })
  }
}

// [Công dụng] Lấy trạng thái làm việc của người đang đăng nhập (hiện nút 'Tôi đã đi làm lại').
async function getMyAvailability(userId) {
  try {
    const u = await fastify.mongo.db.collection('users').findOne({ _id: normalizeObjectId(userId) }, { projection: { availability: 1 } })
    return u && u.availability ? u.availability : STAFF_AVAILABLE
  } catch (err) {
    fastify.log.error(err)
    return STAFF_AVAILABLE
  }
}

// ---- Nhắc lịch theo khoảng thời gian: hôm nay / tuần này / tháng này ----
// dueDate lưu dạng chuỗi "YYYY-MM-DD" nên so sánh chuỗi là đúng thứ tự thời gian.
//  - Hôm nay: việc có ngày hẹn đúng hôm nay.  - Quá hạn: việc chưa làm có ngày hẹn trước hôm nay (chỉ có ở tab "Chờ thực hiện").
//  - due: hôm nay + quá hạn, dùng cho huy hiệu trên menu (tổng số việc nhân viên cần làm ngay).
//  - Tuần này: từ thứ Hai đến Chủ nhật của tuần hiện tại.  - Tháng này: từ ngày 1 đến ngày cuối tháng.
// [Công dụng] Tính khoảng ngày hôm nay / quá hạn / tuần này / tháng này để lọc nhắc lịch (dueDate là chuỗi yyyy-mm-dd nên so sánh chuỗi đúng thứ tự).
function reminderPeriodRanges() {
  const now = new Date()
  const today = toLocalDateString(now)
  const mondayOffset = (now.getDay() + 6) % 7
  const weekStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset)
  const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() - mondayOffset + 6)
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0)
  return {
    today,
    overdue: { $lt: today },
    due: { $lte: today },
    week: { $gte: toLocalDateString(weekStart), $lte: toLocalDateString(weekEnd) },
    month: { $gte: toLocalDateString(monthStart), $lte: toLocalDateString(monthEnd) }
  }
}

// Số việc chăm sóc cần làm ngay (hôm nay + quá hạn) của người đang đăng nhập -> huy hiệu trên menu
// [Công dụng] Đếm việc chăm sóc cần làm ngay (hôm nay + quá hạn) để hiện huy hiệu trên menu.
async function countTodayReminders(req) {
  try {
    return await fastify.mongo.db.collection('reminders').countDocuments({
      ...scopeFilter(req, 'assignedTo'),
      status: 'Chờ thực hiện',
      dueDate: reminderPeriodRanges().due
    })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Nhân viên (role 'user') CHƯA có nhân viên chăm sóc phụ: chưa chỉ định, người phụ đã bị xóa, hoặc tự đặt mình làm phụ.
// Không lưu riêng: tính trực tiếp từ users.backupStaffId nên luôn đúng ngay khi cấp / sửa / xóa tài khoản.
// [Công dụng] Tìm nhân viên chưa có người chăm sóc phụ (chưa chỉ định, người phụ đã xóa, hoặc tự đặt mình) để cảnh báo admin.
async function getStaffWithoutBackup() {
  try {
    const staffAll = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }, { projection: { name: 1, username: 1, role: 1, backupStaffId: 1 } }).toArray()
    const ids = new Set(staffAll.map(a => String(a._id)))
    return staffAll
      .filter(a => a.role === 'user' && (!a.backupStaffId || !ids.has(String(a.backupStaffId)) || String(a.backupStaffId) === String(a._id)))
      .map(a => ({ _id: String(a._id), name: a.name || a.username }))
      .sort((x, y) => x.name.localeCompare(y.name, 'vi'))
  } catch (err) {
    fastify.log.error(err)
    return []
  }
}

// Số khách hàng CHƯA có nhân viên chuyên quản (assignedTo rỗng) - gồm cả khách đang ở kho chờ phân công
// [Công dụng] Đếm khách chưa có nhân viên chuyên quản.
async function countUnassignedCustomers() {
  try {
    return await fastify.mongo.db.collection('customers').countDocuments({ assignedTo: null })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Số khách đang cần admin xử lý: (1) nằm trong kho chờ phân công, (2) chủ cũ đã đi làm lại nhưng khách chưa được trả
// [Công dụng] Đếm khách cần admin xử lý: nằm trong kho chờ phân công hoặc chủ cũ đã đi làm lại nhưng chưa được trả khách.
async function countPendingReassign() {
  try {
    const db = fastify.mongo.db
    const staffAll = await db.collection('users').find({ role: { $in: STAFF_ROLES } }, { projection: { _id: 1, availability: 1, backupStaffId: 1 } }).toArray()
    const byId = new Map(staffAll.map(a => [String(a._id), a]))
    const away = staffAll.filter(a => !isStaffAvailable(a))
    // Chủ gốc đang vắng nhưng người phụ đã đi làm lại: khách chưa nằm ở người phụ cũng cần admin xem
    const backupReady = away
      .filter(a => a.backupStaffId && isStaffAvailable(byId.get(String(a.backupStaffId))))
      .map(a => ({ returnToStaffId: a._id, assignedTo: { $ne: a.backupStaffId } }))
    return await db.collection('customers').countDocuments({
      $or: [
        { pendingReassign: true, assignedTo: null },
        { returnToStaffId: { $exists: true, $nin: [null, ...away.map(a => a._id)] } },
        ...backupReady
      ]
    })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Đưa 1 khách về kho chờ admin phân công (chỉ khi khách vẫn đang thuộc fromId). Trả về true nếu chuyển được.
// [Công dụng] Đưa khách về kho chờ admin phân công khi không có người nhận thay thế.
async function sendCustomerToPool(db, c, { fromId, fromName, reasonType, returnToStaffId, request, approver, source, note }) {
  const set = { assignedTo: null, pendingReassign: true, pendingReassignAt: new Date(), pendingReassignReason: reasonType, handoverAt: new Date() }
  const update = { $set: set }
  if (returnToStaffId) set.returnToStaffId = returnToStaffId
  else update.$unset = { returnToStaffId: '' }
  const res = await db.collection('customers').updateOne({ _id: c._id, assignedTo: fromId }, update)
  if (res.modifiedCount !== 1) return false
  await moveCustomerRecords(db, [c._id], fromId, null)
  await recordHandover(db, {
    request: request || null, customer: c, fromId, fromName, toId: null, toName: POOL_NAME,
    reasonType, approver, source, note
  })
  return true
}

// Map _id -> tên hiển thị của các tài khoản
// [Công dụng] Tạo bảng tra tên hiển thị theo _id tài khoản.
async function getStaffNameMap(db, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))].filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))
  if (!unique.length) return new Map()
  const list = await db.collection('users').find({ _id: { $in: unique } }).toArray()
  return new Map(list.map(u => [u._id.toString(), u.name || u.username]))
}

// Map _id -> tài khoản NỘI BỘ còn tồn tại (admin / nhân viên)
// [Công dụng] Tạo bảng tra các tài khoản nội bộ còn tồn tại theo _id.
async function getValidStaffMap(db, ids) {
  const unique = [...new Set((ids || []).filter(Boolean).map(String))].filter(id => ObjectId.isValid(id)).map(id => new ObjectId(id))
  if (!unique.length) return new Map()
  const list = await db.collection('users').find({ _id: { $in: unique }, role: { $in: STAFF_ROLES } }).toArray()
  return new Map(list.map(u => [u._id.toString(), u]))
}

// [Công dụng] Đếm yêu cầu bàn giao đang chờ duyệt (huy hiệu cho admin).
async function countPendingHandovers() {
  try {
    return await fastify.mongo.db.collection('handover_requests').countDocuments({ status: HANDOVER_STATUS.PENDING })
  } catch (err) {
    fastify.log.error(err)
    return 0
  }
}

// Chuyển dữ liệu đang xử lý của các khách hàng sang người mới (chỉ những bản ghi đang gán cho người cũ):
// đơn hàng, phiếu bảo hành, lịch nhắc chưa xong, khiếu nại chưa đóng. Dữ liệu đã hoàn tất vẫn giữ nguyên.
// [Công dụng] Chuyển đơn, bảo hành, lịch nhắc chưa xong, khiếu nại chưa đóng của khách sang người phụ trách mới; dữ liệu đã hoàn tất giữ nguyên.
async function moveCustomerRecords(db, customerIds, fromId, toId) {
  if (!customerIds.length) return
  const byCustomer = { customerId: { $in: customerIds }, assignedTo: fromId }
  const change = { $set: { assignedTo: toId } }
  await Promise.all([
    db.collection('orders').updateMany(byCustomer, change),
    db.collection('warranties').updateMany(byCustomer, change),
    db.collection('reminders').updateMany({ ...byCustomer, status: REMINDER_STATUSES[0] }, change),
    db.collection('complaints').updateMany({ ...byCustomer, status: { $ne: COMPLAINT_STATUS.CLOSED } }, change)
  ])
}

// Ghi 1 dòng lịch sử bàn giao + 1 dòng vào lịch sử chăm sóc của khách hàng
// [Công dụng] Ghi 1 dòng lịch sử bàn giao và 1 dòng vào lịch sử chăm sóc của khách.
async function recordHandover(db, { request, customer, fromId, fromName, toId, toName, reasonType, approver, source, note }) {
  await db.collection('handover_logs').insertOne({
    requestId: request ? request._id : null,
    requestCode: request ? request.requestCode : '',
    customerId: customer._id,
    customerCode: customer.customerCode || '',
    customerName: customer.name || '',
    fromStaffId: fromId,
    fromStaffName: fromName,
    toStaffId: toId,
    toStaffName: toName,
    reasonType,
    leaveFrom: request ? (request.leaveFrom || '') : '',
    leaveTo: request ? (request.leaveTo || '') : '',
    source, // 'request' = qua yêu cầu được admin duyệt, 'account_removed' = admin xóa tài khoản nhân viên
    note: note || '',
    approvedBy: approver ? normalizeObjectId(approver.id) : null,
    approvedByName: approver ? (approver.name || approver.username || 'Admin') : 'Hệ thống',
    createdAt: new Date()
  })
  await logActivity(db, {
    customerId: customer._id,
    type: 'Bàn giao khách hàng',
    note: `${fromName} bàn giao cho ${toName} (${reasonType})${note ? `. Ghi chú: ${note}` : ''}`,
    userId: approver ? approver.id : null
  })
}

// Admin xóa tài khoản nhân viên = nghỉ hẳn: khách do người đó chuyên quản được chuyển cho nhân viên phụ của họ
// (nếu có), không có thì về "chưa phân công". Người bị xóa cũng được gỡ khỏi vị trí phụ của người khác.
// [Công dụng] Khi admin xóa tài khoản nhân viên: khách chuyển cho người phụ (hoặc về kho chờ), gỡ các tham chiếu và hủy yêu cầu đang chờ.
async function handoverOnAccountRemoval(db, removed, admin) {
  const customersCol = db.collection('customers')
  const owned = await customersCol.find({ assignedTo: removed._id }).toArray()
  let backup = removed.backupStaffId ? (await getValidStaffMap(db, [removed.backupStaffId])).get(String(removed.backupStaffId)) : null
  if (backup && !isStaffAvailable(backup)) backup = null // người phụ đang vắng -> không giao cho họ
  const removedName = removed.name || removed.username || 'Nhân viên đã xóa'

  for (const c of owned) {
    if (backup && String(backup._id) !== String(removed._id)) {
      await customersCol.updateOne({ _id: c._id }, { $set: { assignedTo: backup._id }, $unset: { returnToStaffId: '' } })
      await moveCustomerRecords(db, [c._id], removed._id, backup._id)
      await recordHandover(db, {
        request: null, customer: c, fromId: removed._id, fromName: removedName,
        toId: backup._id, toName: backup.name || backup.username, reasonType: 'Nghỉ việc',
        approver: admin, source: 'account_removed', note: 'Tài khoản nhân viên bị xóa khỏi hệ thống'
      })
    } else {
      // Không có người phụ đang làm việc -> về kho chờ admin phân công (giữ chủ gốc nếu đang giữ hộ người khác)
      const keep = c.returnToStaffId && String(c.returnToStaffId) !== String(removed._id) ? c.returnToStaffId : null
      await sendCustomerToPool(db, c, {
        fromId: removed._id, fromName: removedName, reasonType: 'Nghỉ việc', returnToStaffId: keep,
        request: null, approver: admin, source: 'account_removed_to_pool',
        note: 'Tài khoản bị xóa; không có nhân viên chăm sóc phụ đang làm việc'
      })
    }
  }
  // Gỡ người bị xóa khỏi vị trí phụ của nhân viên khác, và khỏi mọi tham chiếu "trả lại"
  await db.collection('users').updateMany({ backupStaffId: removed._id }, { $set: { backupStaffId: null } })
  await customersCol.updateMany({ returnToStaffId: removed._id }, { $unset: { returnToStaffId: '' } })
  // Yêu cầu bàn giao đang chờ của người này không còn ý nghĩa
  await db.collection('handover_requests').updateMany(
    { fromStaffId: removed._id, status: HANDOVER_STATUS.PENDING },
    { $set: { status: HANDOVER_STATUS.CANCELED, reviewNote: 'Tài khoản nhân viên đã bị xóa', reviewedAt: new Date() } }
  )
}

// [Công dụng] Kiểm tra quyền xem yêu cầu bàn giao (admin, người bàn giao, người tạo).
function canViewHandover(req, request) {
  if (req.user.role === 'admin') return true
  const me = String(req.user.id)
  return String(request.fromStaffId || '') === me || String(request.createdBy || '') === me
}

// Nhân viên phụ hợp lệ (còn tồn tại, khác chính mình) của 1 nhân viên; null nếu chưa có
// [Công dụng] Lấy nhân viên phụ hợp lệ của 1 nhân viên, chưa có thì trả null.
async function getBackupAccount(db, staffAccountOrId) {
  const account = staffAccountOrId && staffAccountOrId._id ? staffAccountOrId : await db.collection('users').findOne({ _id: normalizeObjectId(staffAccountOrId) })
  if (!account || !account.backupStaffId || String(account.backupStaffId) === String(account._id)) return null
  return (await getValidStaffMap(db, [account.backupStaffId])).get(String(account.backupStaffId)) || null
}

// Danh sách khách mà nhân viên đang chuyên quản; đánh dấu khách đã nằm trong 1 yêu cầu đang chờ duyệt.
// returnMode = true: chỉ các khách đang giữ hộ (có returnToStaffId) để trả về chủ cũ.
// [Công dụng] Lấy danh sách khách có thể bàn giao, đánh dấu khách đã nằm trong yêu cầu đang chờ; returnMode chỉ lấy khách đang giữ hộ để trả chủ cũ.
async function loadHandoverCandidates(db, fromId, returnMode = false) {
  const pending = await db.collection('handover_requests')
    .find({ status: HANDOVER_STATUS.PENDING, fromStaffId: fromId }, { projection: { customerIds: 1 } }).toArray()
  const locked = new Set(pending.flatMap(r => (r.customerIds || []).map(String)))
  const filter = { assignedTo: fromId }
  if (returnMode) filter.returnToStaffId = { $ne: null, $exists: true }
  const customers = await db.collection('customers').find(filter).sort({ name: 1 }).toArray()
  const returnNames = returnMode ? await getStaffNameMap(db, customers.map(c => c.returnToStaffId)) : new Map()
  return customers.map(c => ({
    _id: c._id,
    customerCode: c.customerCode,
    name: c.name,
    phone: c.phone || '',
    returnToName: c.returnToStaffId ? (returnNames.get(String(c.returnToStaffId)) || '') : '',
    locked: locked.has(String(c._id))
  }))
}

// [Công dụng] Dữ liệu cho form tạo yêu cầu bàn giao.
async function buildHandoverForm(req, { fromIdRaw, form, error } = {}) {
  const db = fastify.mongo.db
  const isAdminUser = req.user.role === 'admin'
  const fromId = isAdminUser ? normalizeObjectId(fromIdRaw) : normalizeObjectId(req.user.id)
  const staffList = isAdminUser
    ? await db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
    : []
  const candidates = fromId ? await loadHandoverCandidates(db, fromId, false) : []
  const returnCandidates = fromId ? await loadHandoverCandidates(db, fromId, true) : []
  const fromAccount = fromId ? await db.collection('users').findOne({ _id: fromId, role: { $in: STAFF_ROLES } }) : null
  const backup = fromAccount ? await getBackupAccount(db, fromAccount) : null
  return {
    user: req.user,
    staffList,
    fromStaffId: fromId ? String(fromId) : '',
    candidates,
    returnCandidates,
    backupName: backup ? (backup.name || backup.username) : '',
    hasBackup: !!backup && isStaffAvailable(backup),
    backupAway: !!backup && !isStaffAvailable(backup),
    reasons: HANDOVER_REASONS,
    form: form || {},
    error: error || null
  }
}

// ---------- Danh sách yêu cầu ----------
// [Công dụng] Danh sách yêu cầu bàn giao, lọc theo trạng thái kèm số đếm.
fastify.get('/handovers', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const me = normalizeObjectId(req.user.id)
  const base = req.user.role === 'admin' ? {} : { $or: [{ fromStaffId: me }, { createdBy: me }] }
  const statusFilter = HANDOVER_STATUS_LIST.includes(req.query.status) ? req.query.status : ''
  const filter = statusFilter ? { ...base, status: statusFilter } : base

  const [requests, countRows] = await Promise.all([
    db.collection('handover_requests').find(filter).sort({ createdAt: -1 }).limit(300).toArray(),
    db.collection('handover_requests').aggregate([{ $match: base }, { $group: { _id: '$status', n: { $sum: 1 } } }]).toArray()
  ])
  const counts = Object.fromEntries(countRows.map(r => [r._id, r.n]))
  const names = await getStaffNameMap(db, requests.flatMap(r => [r.fromStaffId, r.createdBy]))

  return reply.view('handovers.pug', {
    user: req.user,
    requests: requests.map(r => ({
      ...r,
      fromName: names.get(String(r.fromStaffId)) || r.fromStaffName || 'Không rõ',
      createdByName: names.get(String(r.createdBy)) || 'Không rõ',
      createdAtText: formatDate(r.createdAt),
      customerCount: (r.customerIds || []).length
    })),
    statusFilter, counts, statuses: HANDOVER_STATUS_LIST
  })
})

// ---------- Tạo yêu cầu ----------
// [Công dụng] Hiển thị form tạo yêu cầu bàn giao.
fastify.get('/handovers/new', { preHandler: staff }, async (req, reply) => {
  return reply.view('handover_form.pug', await buildHandoverForm(req, { fromIdRaw: req.query.from }))
})

// [Công dụng] Tạo yêu cầu bàn giao: kiểm tra lý do, ngày nghỉ, khách chọn phải thuộc đúng người bàn giao và chưa nằm trong yêu cầu khác.
fastify.post('/handovers/new', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const isAdminUser = req.user.role === 'admin'
  const fromId = isAdminUser ? normalizeObjectId(body.fromStaffId) : normalizeObjectId(req.user.id)
  const fail = async message => reply.view('handover_form.pug', await buildHandoverForm(req, { fromIdRaw: fromId, form: body, error: message }))

  if (!fromId) return fail('Vui lòng chọn nhân viên cần bàn giao khách hàng.')
  const fromAccount = await db.collection('users').findOne({ _id: fromId, role: { $in: STAFF_ROLES } })
  if (!fromAccount) return fail('Không tìm thấy tài khoản nhân viên.')

  const reasonType = String(body.reasonType || '')
  if (!HANDOVER_REASONS.includes(reasonType)) return fail('Vui lòng chọn lý do bàn giao.')
  const isReturn = reasonType === HANDOVER_RETURN

  const leaveFrom = String(body.leaveFrom || '').trim()
  const leaveTo = String(body.leaveTo || '').trim()
  if (reasonType === 'Nghỉ phép') {
    if (!leaveFrom || !leaveTo) return fail('Nghỉ phép: vui lòng nhập ngày bắt đầu và ngày dự kiến đi làm lại.')
    if (leaveTo < leaveFrom) return fail('Ngày đi làm lại không được trước ngày bắt đầu nghỉ.')
  }

  const idList = [...new Set(toArrayField(body.customerIds).map(normalizeObjectId).filter(Boolean).map(String))].map(id => new ObjectId(id))
  if (!idList.length) return fail('Vui lòng chọn ít nhất 1 khách hàng để bàn giao.')

  // Chỉ nhận khách đang do đúng người này chuyên quản và chưa nằm trong yêu cầu nào đang chờ
  const candidates = await loadHandoverCandidates(db, fromId, isReturn)
  const allowed = new Map(candidates.filter(c => !c.locked).map(c => [String(c._id), c]))
  if (idList.some(id => !allowed.has(String(id)))) {
    return fail('Danh sách khách hàng không hợp lệ (có khách không thuộc nhân viên này hoặc đã nằm trong yêu cầu khác đang chờ duyệt).')
  }

  const now = new Date()
  const inserted = await db.collection('handover_requests').insertOne({
    requestCode: `BG-${Date.now().toString().slice(-7)}`,
    fromStaffId: fromId,
    fromStaffName: fromAccount.name || fromAccount.username,
    customerIds: idList,
    reasonType,
    leaveFrom: reasonType === 'Nghỉ phép' ? leaveFrom : '',
    leaveTo: reasonType === 'Nghỉ phép' ? leaveTo : '',
    note: String(body.note || '').trim(),
    status: HANDOVER_STATUS.PENDING,
    createdBy: normalizeObjectId(req.user.id),
    createdAt: now
  })
  return reply.redirect(`/handovers/detail/${inserted.insertedId}`)
})

// ---------- Chi tiết + duyệt ----------
// Người nhận của từng khách trong 1 yêu cầu (null nếu không xác định được)
// [Công dụng] Xác định người nhận của từng khách (nghỉ phép/nghỉ việc -> người phụ đang làm việc; đi làm lại -> chủ cũ).
async function resolveHandoverTargets(db, request, customers) {
  const isReturn = request.reasonType === HANDOVER_RETURN
  if (isReturn) {
    const valid = await getValidStaffMap(db, customers.map(c => c.returnToStaffId))
    return c => {
      const t = c.returnToStaffId ? valid.get(String(c.returnToStaffId)) : null
      return t && String(t._id) !== String(request.fromStaffId) ? t : null
    }
  }
  // Người phụ phải đang làm việc; nếu vắng / chưa chỉ định thì trả null -> khách về kho chờ admin phân công
  const backup = await getBackupAccount(db, request.fromStaffId)
  const usable = isStaffAvailable(backup) ? backup : null
  return () => usable
}

// [Công dụng] Dữ liệu trang chi tiết yêu cầu: từng khách sẽ chuyển cho ai, cảnh báo thiếu người nhận, quyền duyệt/hủy.
async function buildHandoverDetail(req, request, extra = {}) {
  const db = fastify.mongo.db
  const ids = request.customerIds || []
  const customers = await db.collection('customers').find({ _id: { $in: ids } }).toArray()
  const customerById = new Map(customers.map(c => [String(c._id), c]))
  const targetFor = await resolveHandoverTargets(db, request, customers)
  const names = await getStaffNameMap(db, [request.fromStaffId, request.createdBy, request.reviewedBy, ...customers.map(c => c.assignedTo)])
  const isPending = request.status === HANDOVER_STATUS.PENDING

  const rows = ids.map(id => {
    const c = customerById.get(String(id))
    if (!c) return { id, missing: true }
    const stale = String(c.assignedTo || '') !== String(request.fromStaffId)
    const target = targetFor(c)
    return {
      id, _id: c._id, customerCode: c.customerCode, name: c.name,
      stale,
      currentOwnerName: c.assignedTo ? (names.get(String(c.assignedTo)) || 'Chưa rõ') : 'Chưa phân công',
      targetName: target ? (target.name || target.username) : (request.reasonType === HANDOVER_RETURN ? '' : POOL_NAME),
      hasTarget: !!target || request.reasonType !== HANDOVER_RETURN,
      toPool: !target && request.reasonType !== HANDOVER_RETURN
    }
  })
  const missingTarget = isPending && rows.some(r => !r.missing && !r.stale && !r.hasTarget)

  const logs = request.status === HANDOVER_STATUS.APPROVED
    ? await db.collection('handover_logs').find({ requestId: request._id }).sort({ createdAt: 1 }).toArray()
    : []

  return {
    user: req.user,
    request: {
      ...request,
      fromName: names.get(String(request.fromStaffId)) || request.fromStaffName || 'Không rõ',
      createdByName: names.get(String(request.createdBy)) || 'Không rõ',
      reviewedByName: request.reviewedByName || names.get(String(request.reviewedBy)) || '',
      createdAtText: formatDateTime(request.createdAt),
      reviewedAtText: request.reviewedAt ? formatDateTime(request.reviewedAt) : '',
      leaveFromText: request.leaveFrom ? formatDate(request.leaveFrom) : '',
      leaveToText: request.leaveTo ? formatDate(request.leaveTo) : ''
    },
    rows, logs: logs.map(l => ({ ...l, createdAtText: formatDateTime(l.createdAt) })),
    isPending, missingTarget,
    poolCount: rows.filter(r => r.toPool && !r.stale).length,
    isReturn: request.reasonType === HANDOVER_RETURN,
    canReview: req.user.role === 'admin' && isPending,
    canCancel: isPending && canViewHandover(req, request),
    error: null, success: null,
    ...extra
  }
}

// [Công dụng] Tìm yêu cầu bàn giao và kiểm tra quyền xem, trả 404/403 nếu không hợp lệ.
async function findHandoverForRequest(req, reply) {
  const id = normalizeObjectId(req.params.id)
  const request = id ? await fastify.mongo.db.collection('handover_requests').findOne({ _id: id }) : null
  if (!request) { reply.status(404).send('❌ Không tìm thấy yêu cầu bàn giao'); return null }
  if (!canViewHandover(req, request)) { reply.status(403).send('❌ Bạn không có quyền xem yêu cầu này'); return null }
  return request
}

// [Công dụng] Xem chi tiết yêu cầu bàn giao.
fastify.get('/handovers/detail/:id', { preHandler: staff }, async (req, reply) => {
  const request = await findHandoverForRequest(req, reply)
  if (!request) return
  const flash = req.query.done ? { success: String(req.query.done).slice(0, 200) } : {}
  return reply.view('handover_detail.pug', await buildHandoverDetail(req, request, flash))
})

// [Công dụng] Admin duyệt: nhận yêu cầu nguyên tử, chuyển khách + dữ liệu liên quan, cập nhật trạng thái tạm vắng/đi làm lại; không có người nhận thì khách về kho chờ.
fastify.post('/handovers/:id/approve', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const request = await findHandoverForRequest(req, reply)
  if (!request) return
  const showError = async msg => reply.view('handover_detail.pug', await buildHandoverDetail(req, request, { error: msg }))
  if (request.status !== HANDOVER_STATUS.PENDING) return showError('Yêu cầu này đã được xử lý trước đó.')

  const body = req.body || {}
  const reviewNote = String(body.reviewNote || '').trim()
  const fromId = request.fromStaffId
  const fromAccount = await db.collection('users').findOne({ _id: fromId })
  const fromName = fromAccount ? (fromAccount.name || fromAccount.username) : (request.fromStaffName || 'Nhân viên')

  const customers = await db.collection('customers').find({ _id: { $in: request.customerIds || [] } }).toArray()
  const targetFor = await resolveHandoverTargets(db, request, customers)
  const isReturn = request.reasonType === HANDOVER_RETURN

  const actionable = customers.filter(c => String(c.assignedTo || '') === String(fromId))
  // Trả khách về chủ cũ thì bắt buộc phải còn chủ cũ. Nghỉ phép / nghỉ việc mà không có người phụ đang làm việc
  // thì KHÔNG báo lỗi nữa: khách về kho chờ admin phân công.
  if (isReturn && actionable.some(c => !targetFor(c))) {
    return showError('Có khách hàng không còn chủ cũ hợp lệ để trả về. Hãy từ chối yêu cầu này.')
  }

  // Nhận yêu cầu một cách nguyên tử: 2 admin cùng bấm duyệt thì chỉ 1 người thực hiện được
  const claim = await db.collection('handover_requests').updateOne(
    { _id: request._id, status: HANDOVER_STATUS.PENDING },
    { $set: { status: HANDOVER_STATUS.APPROVED, reviewedBy: normalizeObjectId(req.user.id), reviewedByName: req.user.name || req.user.username, reviewedAt: new Date(), reviewNote } }
  )
  if (claim.modifiedCount !== 1) return showError('Yêu cầu này vừa được xử lý bởi người khác.')

  let applied = 0
  let pooled = 0
  try {
    const returnedOwners = new Set()
    for (const c of actionable) {
      const target = targetFor(c)
      // Nghỉ phép: nhớ chủ gốc để trả lại (giữ chủ gốc nếu khách đã được chuyển tiếp trước đó)
      const keepReturn = request.reasonType === 'Nghỉ phép' ? (c.returnToStaffId || fromId) : null

      if (!target) {
        const ok = await sendCustomerToPool(db, c, {
          fromId, fromName, reasonType: request.reasonType, returnToStaffId: keepReturn,
          request, approver: req.user, source: 'request_to_pool', note: reviewNote || request.note
        })
        if (ok) { applied++; pooled++ }
        continue
      }

      const update = { $set: { assignedTo: target._id, handoverAt: new Date() }, $unset: { ...POOL_FIELDS_UNSET } }
      if (keepReturn && String(keepReturn) !== String(target._id)) update.$set.returnToStaffId = keepReturn
      else update.$unset.returnToStaffId = ''
      const res = await db.collection('customers').updateOne(
        { _id: c._id, assignedTo: fromId }, // chỉ chuyển nếu khách vẫn thuộc người bàn giao
        update
      )
      if (res.modifiedCount !== 1) continue
      await moveCustomerRecords(db, [c._id], fromId, target._id)
      await recordHandover(db, {
        request, customer: c, fromId, fromName, toId: target._id, toName: target.name || target.username,
        reasonType: request.reasonType, approver: req.user, source: 'request', note: reviewNote || request.note
      })
      if (isReturn) returnedOwners.add(String(target._id))
      applied++
    }

    // Cập nhật trạng thái làm việc: nghỉ phép / nghỉ việc -> tạm vắng; được trả khách về = đã đi làm lại
    if (request.reasonType === 'Nghỉ phép' || request.reasonType === 'Nghỉ việc') {
      await setStaffAvailability(db, fromId, STAFF_AWAY, { leaveFrom: request.leaveFrom, leaveTo: request.leaveTo })
    }
    for (const ownerId of returnedOwners) await setStaffAvailability(db, ownerId, STAFF_AVAILABLE)
    await db.collection('handover_requests').updateOne(
      { _id: request._id },
      { $set: { appliedCount: applied, skippedCount: (request.customerIds || []).length - applied, appliedAt: new Date() } }
    )
  } catch (err) {
    fastify.log.error(err)
    if (applied === 0) {
      await db.collection('handover_requests').updateOne(
        { _id: request._id },
        { $set: { status: HANDOVER_STATUS.PENDING }, $unset: { reviewedBy: '', reviewedByName: '', reviewedAt: '' } }
      )
    }
    return showError('Đã xảy ra lỗi khi bàn giao. Vui lòng kiểm tra lại dữ liệu rồi thử lại.')
  }

  const skipped = (request.customerIds || []).length - applied
  const msg = `Đã bàn giao ${applied} khách hàng${pooled ? ` (trong đó ${pooled} khách chuyển về kho chờ admin phân công vì người chăm sóc phụ đang vắng hoặc chưa được chỉ định)` : ''}${skipped ? `, bỏ qua ${skipped} khách (đã đổi người phụ trách hoặc không còn tồn tại)` : ''}.`
  return reply.redirect(`/handovers/detail/${request._id}?done=${encodeURIComponent(msg)}`)
})

// [Công dụng] Admin từ chối yêu cầu (bắt buộc nhập lý do).
fastify.post('/handovers/:id/reject', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const request = await findHandoverForRequest(req, reply)
  if (!request) return
  const reviewNote = String((req.body || {}).reviewNote || '').trim()
  if (!reviewNote) {
    return reply.view('handover_detail.pug', await buildHandoverDetail(req, request, { error: 'Vui lòng nhập lý do từ chối.' }))
  }
  await fastify.mongo.db.collection('handover_requests').updateOne(
    { _id: request._id, status: HANDOVER_STATUS.PENDING },
    { $set: { status: HANDOVER_STATUS.REJECTED, reviewedBy: normalizeObjectId(req.user.id), reviewedByName: req.user.name || req.user.username, reviewedAt: new Date(), reviewNote } }
  )
  return reply.redirect(`/handovers/detail/${request._id}`)
})

// [Công dụng] Người gửi hủy yêu cầu đang chờ duyệt.
fastify.post('/handovers/:id/cancel', { preHandler: staff }, async (req, reply) => {
  const request = await findHandoverForRequest(req, reply)
  if (!request) return
  await fastify.mongo.db.collection('handover_requests').updateOne(
    { _id: request._id, status: HANDOVER_STATUS.PENDING },
    { $set: { status: HANDOVER_STATUS.CANCELED, reviewedAt: new Date(), reviewNote: 'Người gửi đã hủy yêu cầu' } }
  )
  return reply.redirect('/handovers')
})

// ---------- Lịch sử bàn giao ----------
// [Công dụng] Lịch sử các lần bàn giao khách, có tìm kiếm.
fastify.get('/handovers/history', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const me = normalizeObjectId(req.user.id)
  const keyword = String(req.query.keyword || '').trim()
  const regex = buildContainsRegex(keyword)
  const filter = req.user.role === 'admin' ? {} : { $or: [{ fromStaffId: me }, { toStaffId: me }] }
  if (regex) {
    const search = { $or: [{ customerName: regex }, { customerCode: regex }, { fromStaffName: regex }, { toStaffName: regex }, { requestCode: regex }] }
    filter.$and = [search]
  }
  const logs = await db.collection('handover_logs').find(filter).sort({ createdAt: -1 }).limit(500).toArray()
  return reply.view('handover_history.pug', {
    user: req.user, keyword,
    logs: logs.map(l => ({ ...l, createdAtText: formatDateTime(l.createdAt) }))
  })
})

// ================= KHÁCH CHỜ ADMIN PHÂN CÔNG =================
// Gom các khách cần admin xử lý thành 3 nhóm:
//  1. returnGroups: chủ cũ (chuyên quản) ĐÃ ĐI LÀM LẠI (nhân viên tự bấm hoặc admin đổi trạng thái) nhưng khách chưa được trả -> admin xác nhận trả về chủ cũ
//  2. backupGroups: chủ cũ vẫn vắng nhưng NGƯỜI PHỤ đã đi làm lại -> khách (trong kho hoặc đang ở người giữ hộ khác) được gợi ý giao người phụ giữ hộ
//  3. poolList: khách trong kho mà cả chuyên quản lẫn người phụ đều vắng / không có -> admin tự chọn người nhận
// [Công dụng] Gom khách cần admin xử lý thành 3 nhóm: trả về chủ cũ đã đi làm lại, giao cho người phụ giữ hộ, khách trong kho chờ phân công.
async function buildPoolOverview(db) {
  const staffAll = await db.collection('users').find({ role: { $in: STAFF_ROLES } }).toArray()
  const staffById = new Map(staffAll.map(s => [String(s._id), s]))
  const awayIds = staffAll.filter(s => !isStaffAvailable(s)).map(s => s._id)
  const nameOf = s => (s ? (s.name || s.username) : '')

  // Chủ gốc đang vắng nhưng người phụ đã đi làm lại: khách đang ở người giữ hộ khác (hoặc trong kho) cũng được gợi ý giao người phụ
  const backupReady = staffAll
    .filter(a => !isStaffAvailable(a) && a.backupStaffId && isStaffAvailable(staffById.get(String(a.backupStaffId))))
    .map(a => ({ returnToStaffId: a._id, assignedTo: { $ne: a.backupStaffId } }))

  const customers = await db.collection('customers').find({
    $or: [
      { pendingReassign: true, assignedTo: null },
      { returnToStaffId: { $exists: true, $nin: [null, ...awayIds] } },
      ...backupReady
    ]
  }).sort({ name: 1 }).toArray()

  const returnGroups = new Map()
  const backupGroups = new Map()
  const poolList = []
  const backupCache = new Map()
  const backupOf = async owner => {
    const key = String(owner._id)
    if (!backupCache.has(key)) backupCache.set(key, await getBackupAccount(db, owner))
    return backupCache.get(key)
  }
  const addTo = (map, owner, extra, row) => {
    const key = String(owner._id)
    if (!map.has(key)) map.set(key, { ownerId: key, ownerName: nameOf(owner), ...extra, customers: [] })
    map.get(key).customers.push(row)
  }

  for (const c of customers) {
    const owner = c.returnToStaffId ? staffById.get(String(c.returnToStaffId)) : null
    const inPool = c.pendingReassign === true && !c.assignedTo
    const holder = c.assignedTo ? staffById.get(String(c.assignedTo)) : null
    const row = {
      _id: c._id, customerCode: c.customerCode, name: c.name, phone: c.phone || '',
      holderName: c.assignedTo ? (nameOf(holder) || 'Chưa rõ') : POOL_NAME,
      ownerName: nameOf(owner),
      reason: c.pendingReassignReason || '',
      sinceText: c.pendingReassignAt ? formatDateTime(c.pendingReassignAt) : ''
    }
    if (owner && isStaffAvailable(owner)) {
      addTo(returnGroups, owner, {}, row)
    } else {
      const backup = owner ? await backupOf(owner) : null
      if (backup && isStaffAvailable(backup) && String(c.assignedTo || '') !== String(backup._id)) {
        addTo(backupGroups, owner, { backupName: nameOf(backup) }, row)
      } else if (inPool) {
        poolList.push(row)
      }
    }
  }

  return {
    returnGroups: [...returnGroups.values()],
    backupGroups: [...backupGroups.values()],
    poolList,
    availableStaff: staffAll.filter(isStaffAvailable).sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'vi'))
      .map(s => ({ _id: s._id, name: nameOf(s), role: s.role })),
    total: customers.length
  }
}

// [Công dụng] Trang 'Khách chờ admin phân công'.
fastify.get('/handovers/pool', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const overview = await buildPoolOverview(fastify.mongo.db)
  return reply.view('handover_pool.pug', {
    user: req.user, ...overview,
    success: req.query.done ? String(req.query.done).slice(0, 300) : null,
    error: req.query.error ? String(req.query.error).slice(0, 300) : null
  })
})

// [Công dụng] Hàm tiện ích chuyển về trang kho chờ kèm thông báo thành công/lỗi.
const poolRedirect = (reply, kind, msg) => reply.redirect(`/handovers/pool?${kind}=${encodeURIComponent(msg)}`)
const poolUpdateUnset = extra => ({ ...POOL_FIELDS_UNSET, ...extra })

// Admin chọn nhân viên nhận các khách trong kho (tạm thời: vẫn nhớ chủ gốc để trả lại; vĩnh viễn: bỏ liên kết chủ gốc)
// [Công dụng] Admin chọn nhân viên nhận khách trong kho (tạm thời hoặc vĩnh viễn).
fastify.post('/handovers/pool/assign', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const toId = normalizeObjectId(body.toStaffId)
  const target = toId ? await db.collection('users').findOne({ _id: toId, role: { $in: STAFF_ROLES } }) : null
  if (!target) return poolRedirect(reply, 'error', 'Vui lòng chọn nhân viên nhận khách.')
  if (!isStaffAvailable(target)) return poolRedirect(reply, 'error', 'Nhân viên được chọn đang tạm vắng, hãy chọn người khác.')

  const idList = [...new Set(toArrayField(body.customerIds).map(normalizeObjectId).filter(Boolean).map(String))].map(id => new ObjectId(id))
  if (!idList.length) return poolRedirect(reply, 'error', 'Vui lòng chọn ít nhất 1 khách hàng.')

  const permanent = body.mode === 'permanent'
  const customers = await db.collection('customers').find({ _id: { $in: idList }, pendingReassign: true, assignedTo: null }).toArray()
  const targetName = target.name || target.username
  let applied = 0
  for (const c of customers) {
    const update = { $set: { assignedTo: target._id, handoverAt: new Date() }, $unset: poolUpdateUnset() }
    if (permanent || (c.returnToStaffId && String(c.returnToStaffId) === String(target._id))) update.$unset.returnToStaffId = ''
    const res = await db.collection('customers').updateOne({ _id: c._id, pendingReassign: true, assignedTo: null }, update)
    if (res.modifiedCount !== 1) continue
    await moveCustomerRecords(db, [c._id], null, target._id)
    await recordHandover(db, {
      request: null, customer: c, fromId: null, fromName: POOL_NAME, toId: target._id, toName: targetName,
      reasonType: 'Admin phân công lại', approver: req.user, source: 'pool_assign',
      note: permanent ? 'Phân công vĩnh viễn' : 'Phân công tạm thời (sẽ trả về chủ cũ khi họ đi làm lại)'
    })
    applied++
  }
  return poolRedirect(reply, 'done', `Đã giao ${applied} khách cho ${targetName}${permanent ? ' (vĩnh viễn)' : ' (tạm thời)'}.`)
})

// Chủ cũ đã đi làm lại -> admin xác nhận trả toàn bộ khách (đang ở người giữ hộ hoặc trong kho) về chủ cũ
// [Công dụng] Chủ cũ đã đi làm lại -> admin xác nhận trả toàn bộ khách về chủ cũ.
fastify.post('/handovers/pool/return/:ownerId', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const ownerId = normalizeObjectId(req.params.ownerId)
  const owner = ownerId ? await db.collection('users').findOne({ _id: ownerId, role: { $in: STAFF_ROLES } }) : null
  if (!owner) return poolRedirect(reply, 'error', 'Không tìm thấy nhân viên.')
  if (!isStaffAvailable(owner)) return poolRedirect(reply, 'error', 'Nhân viên này vẫn đang tạm vắng, chưa thể trả khách.')

  const ownerName = owner.name || owner.username
  const customers = await db.collection('customers').find({ returnToStaffId: owner._id }).toArray()
  const names = await getStaffNameMap(db, customers.map(c => c.assignedTo))
  let applied = 0
  for (const c of customers) {
    const from = c.assignedTo || null
    if (from && String(from) === String(owner._id)) { // đã ở đúng chủ cũ, chỉ dọn dấu vết
      await db.collection('customers').updateOne({ _id: c._id }, { $unset: poolUpdateUnset({ returnToStaffId: '' }) })
      continue
    }
    const res = await db.collection('customers').updateOne(
      { _id: c._id, assignedTo: from },
      { $set: { assignedTo: owner._id, handoverAt: new Date() }, $unset: poolUpdateUnset({ returnToStaffId: '' }) }
    )
    if (res.modifiedCount !== 1) continue
    await moveCustomerRecords(db, [c._id], from, owner._id)
    await recordHandover(db, {
      request: null, customer: c, fromId: from, fromName: from ? (names.get(String(from)) || 'Nhân viên giữ hộ') : POOL_NAME,
      toId: owner._id, toName: ownerName, reasonType: HANDOVER_RETURN, approver: req.user, source: 'pool_return',
      note: 'Admin xác nhận trả khách khi chuyên quản đi làm lại'
    })
    applied++
  }
  return poolRedirect(reply, 'done', `Đã trả ${applied} khách về ${ownerName}.`)
})

// Chuyên quản còn vắng nhưng người phụ đã đi làm lại -> admin xác nhận giao khách trong kho cho người phụ giữ hộ
// [Công dụng] Chuyên quản còn vắng nhưng người phụ đã đi làm lại -> giao khách cho người phụ giữ hộ.
fastify.post('/handovers/pool/backup/:ownerId', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const ownerId = normalizeObjectId(req.params.ownerId)
  const owner = ownerId ? await db.collection('users').findOne({ _id: ownerId, role: { $in: STAFF_ROLES } }) : null
  if (!owner) return poolRedirect(reply, 'error', 'Không tìm thấy nhân viên.')
  if (isStaffAvailable(owner)) return poolRedirect(reply, 'error', 'Chuyên quản đã đi làm lại, hãy dùng nút "Trả khách về chủ cũ".')
  const backup = await getBackupAccount(db, owner)
  if (!backup || !isStaffAvailable(backup)) return poolRedirect(reply, 'error', 'Nhân viên chăm sóc phụ chưa sẵn sàng (đang vắng hoặc chưa được chỉ định).')

  const backupName = backup.name || backup.username
  // Mọi khách còn mang dấu "chủ gốc = chuyên quản đang vắng" mà chưa ở người phụ (đang trong kho hoặc ở người giữ hộ khác)
  const customers = await db.collection('customers').find({ returnToStaffId: owner._id, assignedTo: { $ne: backup._id } }).toArray()
  const names = await getStaffNameMap(db, customers.map(c => c.assignedTo))
  let applied = 0
  for (const c of customers) {
    const from = c.assignedTo || null
    const res = await db.collection('customers').updateOne(
      { _id: c._id, assignedTo: from },
      { $set: { assignedTo: backup._id, handoverAt: new Date() }, $unset: poolUpdateUnset() } // vẫn giữ returnToStaffId = chuyên quản
    )
    if (res.modifiedCount !== 1) continue
    await moveCustomerRecords(db, [c._id], from, backup._id)
    await recordHandover(db, {
      request: null, customer: c, fromId: from, fromName: from ? (names.get(String(from)) || 'Nhân viên giữ hộ') : POOL_NAME,
      toId: backup._id, toName: backupName, reasonType: 'Nghỉ phép', approver: req.user, source: 'pool_backup',
      note: 'Nhân viên chăm sóc phụ đã đi làm lại, giữ hộ khách của chuyên quản đang vắng'
    })
    applied++
  }
  return poolRedirect(reply, 'done', `Đã giao ${applied} khách cho ${backupName} giữ hộ ${owner.name || owner.username}.`)
})

// Đổi trạng thái làm việc. Admin: đổi cho bất kỳ ai. Nhân viên: chỉ tự báo "đã đi làm lại" cho chính mình.
// Đặt "tạm vắng" bằng tay KHÔNG tự chuyển khách - muốn chuyển khách hãy tạo yêu cầu bàn giao.
// [Công dụng] Đổi trạng thái làm việc: admin đổi cho bất kỳ ai; nhân viên chỉ tự báo 'đã đi làm lại'. Đặt tạm vắng không tự chuyển khách.
fastify.post('/staff/availability/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const body = req.body || {}
  const id = normalizeObjectId(req.params.id)
  const status = body.status === STAFF_AWAY ? STAFF_AWAY : STAFF_AVAILABLE
  const isSelf = !!id && String(id) === String(req.user.id)
  if (req.user.role !== 'admin' && !(isSelf && status === STAFF_AVAILABLE)) {
    return reply.status(403).send('❌ Bạn không có quyền thực hiện hành động này')
  }
  const account = id ? await db.collection('users').findOne({ _id: id, role: { $in: STAFF_ROLES } }) : null
  if (!account) return reply.status(404).send('❌ Không tìm thấy tài khoản nhân viên')

  if (status === STAFF_AWAY) await setStaffAvailability(db, id, STAFF_AWAY, { leaveFrom: toLocalDateString(new Date()), leaveTo: '' })
  else await setStaffAvailability(db, id, STAFF_AVAILABLE)

  const back = typeof body.back === 'string' && /^\/[^/\\]/.test(body.back) ? body.back : '/dashboard'
  return reply.redirect(back)
})

// Dữ liệu cũ: nhân viên đang có khách bị giữ hộ (returnToStaffId) chắc chắn đang nghỉ phép -> đánh dấu tạm vắng một lần.
// [Công dụng] Chạy khi khởi động: nhân viên đang có khách bị giữ hộ chắc chắn đang nghỉ phép -> đánh dấu tạm vắng (dữ liệu cũ).
async function migrateAvailability() {
  try {
    const db = fastify.mongo.db
    const ownerIds = await db.collection('customers').distinct('returnToStaffId', { returnToStaffId: { $exists: true, $ne: null } })
    for (const id of ownerIds) {
      const account = await db.collection('users').findOne({ _id: id, role: { $in: STAFF_ROLES } })
      if (!account || account.availability) continue
      const last = await db.collection('handover_requests')
        .find({ fromStaffId: id, reasonType: 'Nghỉ phép', status: HANDOVER_STATUS.APPROVED }).sort({ reviewedAt: -1 }).limit(1).toArray()
      await setStaffAvailability(db, id, STAFF_AWAY, { leaveFrom: last[0] ? last[0].leaveFrom : '', leaveTo: last[0] ? last[0].leaveTo : '' })
    }
  } catch (err) {
    fastify.log.error(err)
  }
}

// Chuyển dữ liệu cũ (nhân viên phụ theo từng khách) lên cấp nhân viên. Chạy lại nhiều lần vẫn an toàn:
// nhân viên nào đã có backupStaffId thì bỏ qua; mỗi nhân viên lấy người phụ xuất hiện nhiều nhất trong các khách của họ.
// [Công dụng] Chạy khi khởi động: chuyển dữ liệu cũ (nhân viên phụ theo từng khách) lên cấp nhân viên; chạy lại nhiều lần vẫn an toàn.
async function migrateBackupToStaffLevel() {
  try {
    const db = fastify.mongo.db
    const customersCol = db.collection('customers')
    const old = await customersCol.find({ backupStaffId: { $exists: true } }, { projection: { assignedTo: 1, backupStaffId: 1 } }).toArray()
    if (!old.length) return
    const counts = new Map() // owner -> Map(backup -> n)
    for (const c of old) {
      if (!c.assignedTo || !c.backupStaffId) continue
      const o = String(c.assignedTo)
      if (!counts.has(o)) counts.set(o, new Map())
      const m = counts.get(o)
      m.set(String(c.backupStaffId), (m.get(String(c.backupStaffId)) || 0) + 1)
    }
    for (const [owner, m] of counts) {
      const user = await db.collection('users').findOne({ _id: new ObjectId(owner) })
      if (!user || user.backupStaffId || !STAFF_ROLES.includes(user.role)) continue
      const sorted = [...m.entries()].sort((a, b) => b[1] - a[1])
      const valid = (await getValidStaffMap(db, [sorted[0][0]])).get(sorted[0][0])
      if (!valid || String(valid._id) === owner) continue
      await db.collection('users').updateOne({ _id: user._id }, { $set: { backupStaffId: valid._id } })
      if (sorted.length > 1) fastify.log.warn(`Migration backup: ${user.username} có ${sorted.length} người phụ khác nhau, chọn người xuất hiện nhiều nhất`)
    }
    // Khách đang được giữ hộ (cũ: backupStaffId = chủ cũ khi nghỉ phép) -> returnToStaffId
    await customersCol.updateMany({ backupStaffId: { $ne: null, $exists: true }, returnToStaffId: { $exists: false }, handoverAt: { $exists: true } },
      [{ $set: { returnToStaffId: '$backupStaffId' } }])
    await customersCol.updateMany({ backupStaffId: { $exists: true } }, { $unset: { backupStaffId: '' } })
  } catch (err) {
    fastify.log.error(err)
  }
}

// [Công dụng] Tạo index tăng tốc truy vấn lịch sử và yêu cầu bàn giao.
async function ensureHandoverIndexes() {
  try {
    await fastify.mongo.db.collection('handover_logs').createIndex({ customerId: 1, createdAt: -1 })
    await fastify.mongo.db.collection('handover_requests').createIndex({ status: 1, createdAt: -1 })
  } catch (err) {
    fastify.log.error(err)
  }
}


// ================= CHẠY SERVER =================
// [Công dụng] Khởi động server cổng 3000, chạy các migration/index và các tác vụ quét tự động (bảo hành, sinh nhật, vòng đời, nguy cơ rời bỏ) lặp lại mỗi 6 giờ.
fastify.listen({ port: 3000, host: '0.0.0.0' }, err => {
  if (err) throw err
  console.log('CRM Cửa Hàng Điện Thoại đang chạy tại http://localhost:3000')
  migrateEmployeePositions()
  migrateBackupToStaffLevel()
  ensureAnnouncementIndexes()
  ensureHandoverIndexes()

  // Trạng thái làm việc: đồng bộ dữ liệu cũ (nhân viên đang có khách bị giữ hộ -> tạm vắng)
  migrateAvailability()

  // Quét bảo hành sắp hết hạn -> tự tạo lịch nhắc (chạy ngay khi khởi động rồi lặp lại định kỳ)
  generateWarrantyExpiryReminders()
  setInterval(generateWarrantyExpiryReminders, AUTO_REMINDER_SCAN_INTERVAL_MS).unref()

  // Quét khách hàng có sinh nhật tháng này -> tự tạo lịch nhắc chăm sóc sinh nhật (qua tháng mới sẽ tự tạo tiếp)
  generateBirthdayReminders()
  setInterval(generateBirthdayReminders, AUTO_REMINDER_SCAN_INTERVAL_MS).unref()

  // Quét đơn đã xác nhận -> lịch "Đang dùng" (3/6/12 tháng) và "Tái mua" (từ tháng 18)
  generateLifecycleReminders()
  setInterval(generateLifecycleReminders, AUTO_REMINDER_SCAN_INTERVAL_MS).unref()

  // Quét khách 90 ngày không mua / không liên hệ -> lịch "Nguy cơ rời bỏ"
  generateChurnRiskReminders()
  setInterval(generateChurnRiskReminders, AUTO_REMINDER_SCAN_INTERVAL_MS).unref()
})
