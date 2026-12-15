const path = require('node:path') //Xử lý đường dẫn thư mục, tệp tin.
const fs = require('node:fs') //Đọc, ghi, tạo và xóa tệp tin.
const crypto = require('node:crypto') //Hỗ trợ mã hóa, tạo mã ngẫu nhiên, hash dữ liệu.
const fastify = require('fastify')({ logger: true }) //Khởi tạo máy chủ Backend bằng Fastify.
const bcrypt = require('bcrypt')	// Mã hóa mật khẩu bằng hash và kiểm tra mật khẩu.
const { ObjectId } = require('mongodb') //Sử dụng ObjectId để tìm kiếm và thao tác với ID trong MongoDB.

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

// Cấu hình lịch chăm sóc theo giai đoạn vòng đời( tự động): Đang dùng (3/6/12 tháng)
const USING_FOLLOWUPS = [
  { months: 3, label: '3 tháng' },
  { months: 6, label: '6 tháng' },
  { months: 12, label: '1 năm' }
]
// Gợi ý nội dung nhắc nhở cho nhân viên khi tạo lịch chăm sóc theo giai đoạn vòng đời
const USING_PROMPT = 'hỏi thăm tình trạng sử dụng, gợi ý phụ kiện phù hợp, nhắc vệ sinh / kiểm tra máy định kỳ' //cho giai đoạn đang dùng 3,6,12 tháng sau khi mua
const REBUY_AFTER_MONTHS = 18 //Cấu hình theo giai đoạn tái mua
const REBUY_PROMPT = 'gợi ý đổi máy mới, giới thiệu chương trình thu cũ đổi mới'
const CHURN_RISK_DAYS = 90 // cấu hình theo giai đoạn nguy cơ rời bỏ.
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

// ================= HELPERS (hàm phụ trợ)=================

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

// Tính số ngày từ hôm nay đến một ngày cho trước dùng cho bảo hành, nhắc lịch quá hạn.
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

// Kiểm tra quyền truy cập khách hàng: admin thao tác được tết , khách đã gán nhân viên khác thì bị chặn.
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

// công dụng: Ghi lịch sử chăm sóc khách hàng  - Mỗi sự kiện quan trọng (tạo đơn, xác nhận đơn, hoàn thành lịch nhắc, tạo bảo hành...) đều gọi hàm này để lại dấu vết trên hồ sơ khách.
// Nhận kết nối database và một object gồm: khách nào, loại sự kiện, nội dung, đơn liên quan (nếu có), người thực hiện.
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
// hàm bất đồng bộ async nhận vào 2 thành phần : db: kết nối csdl , các thông tin cần thiết để tạo lịch nhắc
async function createAutoReminder(db, { autoKey, customerId, dueDate, note, assignedTo, source, orderId, warrantyId }) {
  const cid = normalizeObjectId(customerId) //1, Chuyển ID khách hàng về dạng ObjectId hợp lệ.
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
      status: REMINDER_STATUSES[0],  //Lấy trạng thái đầu tiên trong mảng REMINDER_STATUSES làm trạng thái mặc định.
      assignedTo: normalizeObjectId(assignedTo), //Chuyển ID nhân viên về kiểu ObjectId phù hợp với MongoDB.
      createdBy: null, // do hệ thống tạo
      auto: true,
      source,
      autoKey,
      orderId: orderId ? normalizeObjectId(orderId) : null,  //Nếu có ID đơn hàng thì chuẩn hóa thành ObjectId, nếu không có thì lưu null.
      warrantyId: warrantyId ? normalizeObjectId(warrantyId) : null,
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

//===== lịch nhắc bảo hành =====
// Quét phiếu bảo hành sắp hết hạn và tự tạo lịch nhắc cho nhân viên phụ trách khách.
// nếu sau này gia hạn / sửa ngày hết hạn thì phiếu đó được nhắc lại theo hạn mới.
// Nội dung lịch nhắc bảo hành, số ngày còn lại luôn tính theo ngày hôm nay
function warrantyExpiryNote(w) {
  const days = daysUntil(w.expiryDate)
  const when = days === null ? '' : days > 0 ? `còn ${days} ngày` : days === 0 ? 'hôm nay' : `đã qua ${-days} ngày`
  return `Bảo hành ${w.warrantyCode} (${w.productName}) hết hạn ngày ${formatDate(w.expiryDate)}${when ? ` (${when})` : ''} - liên hệ khách kiểm tra máy / giới thiệu dịch vụ.`
}

//Hàm quét
// chống quét dồn
let lastWarrantyScanAt = 0  
async function generateWarrantyExpiryReminders({ force = false } = {}) {
  try {
    // Nếu vừa quét dưới 60 giây và không chống quét dồn thì bỏ qua, trả 0.
    if (!force && Date.now() - lastWarrantyScanAt < 60 * 1000) return 0
    lastWarrantyScanAt = Date.now()
    const db = fastify.mongo.db
    const today = toLocalDateString(new Date())
    const limit = addDaysFromToday(WARRANTY_EXPIRY_REMIND_DAYS)

    // Lịch nhắc bảo hành chưa làm: gỡ nếu phiếu đã bị xóa / đã xử lý xong / đã đổi ngày hết hạn; còn lại thì cập nhật số ngày còn lại theo hôm nay
    const stale = await db.collection('reminders').find({ source: 'warranty-expiry', status: REMINDER_STATUSES[0] }).toArray()
    if (stale.length) {
      const ws = await db.collection('warranties').find({ _id: { $in: stale.map(r => r.warrantyId).filter(Boolean) } }).toArray()
      const wById = new Map(ws.map(w => [String(w._id), w]))
      for (const r of stale) {
        const w = r.warrantyId ? wById.get(String(r.warrantyId)) : null
        const valid = w && w.status !== 'Đã bảo hành xong' && r.autoKey === `warranty-expiry:${w._id}:${w.expiryDate}`
        if (!valid) {
          await db.collection('reminders').deleteOne({ _id: r._id })
        } else {
          const note = warrantyExpiryNote(w)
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
      if (warrantyEffectiveStatus(w) !== 'Còn bảo hành') continue
      const customer = customerById.get(w.customerId.toString())
      if (!customer) continue

      const ok = await createAutoReminder(db, {
        autoKey: `warranty-expiry:${w._id}:${w.expiryDate}`,
        customerId: w.customerId,
        dueDate: today,
        note: warrantyExpiryNote(w),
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

//====== lịch nhắc đang dùng và tái mua======
// Quét đơn đã xác nhận để tạo lịch 'Đang dùng' (3/6/12 tháng) và 'Tái mua' (từ tháng 18), chỉ với đơn có thiết bị.
// 1 .Khởi tạo dữ liệu và thời gian
async function generateLifecycleReminders() {
  try {
    const db = fastify.mongo.db
    const earliest = addDaysFromToday(-LIFECYCLE_CATCHUP_DAYS) //earliest: Tính ngày giới hạn để xác định những lịch nhắc nào cần được tạo.
    //2. Tìm kiếm các đơn hàng hợp lệ
    const cutoff = new Date()
    cutoff.setMonth(cutoff.getMonth() - (REBUY_AFTER_MONTHS + 2))
    const orders = await db.collection('orders')
      .find({ status: 'confirmed', confirmedAt: { $gte: cutoff }, customerId: { $ne: null } })
      .toArray()
    if (!orders.length) return 0
    //3. Lấy danh sách ID sản phẩm và khách hàng
    const productIds = [...new Set(orders.flatMap(o => (o.items || []).map(i => i.productId).filter(Boolean).map(String)))]
      .map(id => normalizeObjectId(id)).filter(Boolean)
    const [products, customers] = await Promise.all([
      productIds.length ? db.collection('products').find({ _id: { $in: productIds } }).toArray() : [],
      db.collection('customers').find({ _id: { $in: [...new Set(orders.map(o => String(o.customerId)))].map(id => normalizeObjectId(id)).filter(Boolean) } }).toArray()
    ])

    //4. Tạo Map để tra cứu dữ liệu nhanh
    const productById = new Map(products.map(p => [p._id.toString(), p]))
    const customerById = new Map(customers.map(c => [c._id.toString(), c]))
    const inWindow = due => due >= earliest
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
      for (const f of USING_FOLLOWUPS) {
        const due = addMonthsLocal(base, f.months) //addMonthsLocal() dùng để tính ngày đến hạn dựa trên ngày xác nhận đơn hàng.
        if (!inWindow(due)) continue
        // 8.  thực hiện tạo lịch nhắc "đang dùng" tự động.
        const ok = await createAutoReminder(db, {
          autoKey: `using:${order._id}:${f.months}m`,
          customerId: order.customerId,
          dueDate: due,
          note: `Chăm sóc định kỳ (${f.label} sau mua) - đơn ${order.orderCode} (${itemSummary}): ${USING_PROMPT}.`,
          assignedTo: owner, source: 'using', orderId: order._id
        })
        if (ok) created++
      }
      //9. Tạo lịch nhắc "tái mua" tự động
      const rebuyDue = addMonthsLocal(base, REBUY_AFTER_MONTHS)
      if (inWindow(rebuyDue)) {
        const ok = await createAutoReminder(db, {
          autoKey: `rebuy:${order._id}`,
          customerId: order.customerId,
          dueDate: rebuyDue,
          note: `Khách đã dùng máy từ đơn ${order.orderCode} (${itemSummary}) được ${REBUY_AFTER_MONTHS} tháng: ${REBUY_PROMPT}.`,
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

// ======= lịch nhắc nguy cơ rời bỏ========
// Tìm khách đã mua nhưng 90 ngày không mua/không tương tác -> tạo lịch 'Nguy cơ rời bỏ'; khách hoạt động lại thì gỡ lịch cũ chưa xử lý.
//1. Khởi tạo dữ liệu và thời gian
async function generateChurnRiskReminders() {
  try {
    const db = fastify.mongo.db
    const today = toLocalDateString(new Date())
    const threshold = addDaysFromToday(-CHURN_RISK_DAYS) //Tính ngày cách hiện tại 90 ngày.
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
      const lastTouchDate = toLocalDateString(new Date(Math.max(...times)))
      //6. Tạo khóa định danh cho lịch nhắc
      const autoKey = `churn-risk:${id}:${lastTouchDate}`
      currentKeyByCustomer.set(id, autoKey)
      //7. Kiểm tra khách hàng có hoạt động trong 90 ngày gần đây không
      if (lastTouchDate > threshold) continue // còn hoạt động trong 90 ngày gần đây
      //8. Tính số ngày khách hàng không hoạt động
      const idleDays = Math.round((new Date(today).getTime() - new Date(lastTouchDate).getTime()) / 86400000)  //Số mili giây trong một ngày.
      //9. Tạo lịch nhắc nguy cơ rời bỏ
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

    //10. Gỡ lịch "nguy cơ rời bỏ" đang chờ mà khách đã có đơn / tương tác mới sau đó
    const pending = await db.collection('reminders').find({ source: 'churn-risk', status: REMINDER_STATUSES[0] }).toArray()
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
function buildBirthdayReminderData(customer) {
  //customer: Thông tin khách hàng truyền vào.
  //!customer: Kiểm tra khách hàng có tồn tại không.
  //!customer.birthDate: Kiểm tra khách hàng có ngày sinh không.
  //isBirthdayThisMonth(): Kiểm tra sinh nhật khách hàng có thuộc tháng hiện tại không.
  if (!customer || !customer.birthDate || !isBirthdayThisMonth(customer.birthDate)) return null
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
  const today = toLocalDateString(now)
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
async function createBirthdayReminder(db, customer) {
  //1.Gọi buildBirthdayReminderData(customer) để tính toán dữ liệu.
  const data = buildBirthdayReminderData(customer)
  if (!data) return false //Nếu không có dữ liệu hợp lệ thì trả về false.
  //2. Nếu hợp lệ thì gọi createAutoReminder() để lưu lịch nhắc vào MongoDB.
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
    //1. Lấy danh sách khách hàng có ngày sinh
    const db = fastify.mongo.db
    const customers = await db.collection('customers')
      .find({ birthDate: { $exists: true, $nin: ['', null] } })
      .toArray()
    //2. Duyệt từng khách hàng và tạo lịch nhắc
    let created = 0
    for (const customer of customers) {
      if (!isBirthdayThisMonth(customer.birthDate)) continue  //isBirthdayThisMonth(): Kiểm tra sinh nhật trong tháng.continue: Nếu không đúng tháng thì bỏ qua.
      //createBirthdayReminder(): Tạo lịch nhắc cho khách hàng.
      if (await createBirthdayReminder(db, customer)) created++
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
async function syncCustomerBirthdayReminder(customerId) {
  try {
    //1. Tìm khách hàng theo ID
    const db = fastify.mongo.db
    const cid = normalizeObjectId(customerId)  
    const customer = cid ? await db.collection('customers').findOne({ _id: cid }) : null 
    if (!customer) return
    //2. Kiểm tra dữ liệu sinh nhật
    const data = buildBirthdayReminderData(customer)
    if (data) {
      //3. Thử tạo lịch nhắc mới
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

//====tự động tạo hồ sơ nhân viên khi cấp một tài khoản đăng nhập cho nhân viên====
async function createEmployeeForUserAccount(accountId, { name, phone, email, birthDate, address }) {
  //1: Tạo hồ sơ nhân viên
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
  //2: Cập nhật tài khoản người dùng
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
// 1.Hiển thị form đăng nhập.
fastify.get('/login', async (req, reply) => {
  // 2: Nếu đã đăng nhập thì chuyển thẳng vào /dashboard, không cần hiện form đăng nhập nữa.
  return reply.view('login.pug')
})

// Xử lý đăng nhập: so khớp mật khẩu (bcrypt, tự nâng cấp mật khẩu thường lên mã hóa), ký JWT, đặt cookie 24 giờ rồi vào /dashboard.
fastify.post('/login', async (req, reply) => {
  const { username, password } = req.body //1. Lấy thông tin tài khoản
  const user = await fastify.mongo.db.collection('users').findOne({ username }) // 2: Tìm tài khoản trong cơ sở dữ liệu MongoDB theo username

  //3 :Kiểm tra tài khoản có tồn tại không
  if (!user) {
    return reply.view('login.pug', { error: 'Tài khoản không tồn tại' })
  }

  // 4:Kiểm tra mật khẩu đã mã hóa hay chưa
  const storedPassword = user.password || ''
  const isHashedPassword = typeof storedPassword === 'string' && storedPassword.startsWith('$2')
  const match = isHashedPassword //So sánh mật khẩu
    ? await bcrypt.compare(password, storedPassword)
    : password === storedPassword
  // 5: Nếu mật khẩu không khớp, trả về trang đăng nhập với thông báo lỗi
  if (!match) {
    return reply.view('login.pug', { error: 'Mật khẩu không chính xác' })
  }
  // 6: Nếu mật khẩu đang lưu chưa được mã hóa, hệ thống sẽ sử dụng bcrypt để mã hóa.
  if (!isHashedPassword) {
    const hashedPassword = await bcrypt.hash(password, 10)
    await fastify.mongo.db.collection('users').updateOne(
      { _id: user._id },
      { $set: { password: hashedPassword } }
    )
  }
  //7 Tạo JWT và lưu Cookie
  const token = fastify.jwt.sign({
    id: user._id,
    username: user.username,
    role: user.role,
    name: user.name || user.username
  })
  // 8. Đặt cookie 'token' với giá trị JWT và các tùy chọn bảo mật, sau đó chuyển hướng người dùng đến trang /dashboard.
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
//  hàm hỗ trợ loadRegisterData(req) kết nối mongo Lấy danh sách nhân viên và khách hàng chưa có tài khoản để hiển thị ở form cấp tài khoản.
async function loadRegisterData(req) {
  const db = fastify.mongo.db // 1. kết nối cơ sở dữ liệu MongoDB.
  const linkableFilter = { userId: null, ...scopeFilter(req, 'assignedTo') } // 2. Tạo điều kiện lọc khách hàng
  // 3. Lấy danh sách nhân viên và khách hàng chưa có tài khoản
  const [staffList, linkableCustomers] = await Promise.all([
    db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray(),  //Lấy danh sách nhân viên
    db.collection('customers').find(linkableFilter).sort({ name: 1 }).toArray() //Lấy danh sách khách hàng chưa có tài khoản (nhân viên chỉ thấy khách mình phụ trách)
  ])
  return { staffList, linkableCustomers } //Trả về hai danh sách để giao diện Pug sử dụng.
}

//=====  Hiển thị form cấp tài khoản =====
// công dụng :Hiển thị trang cấp tài khoản cho Admin và nhân viên.
fastify.get('/register', { preHandler: staff }, async (req, reply) => {
  // 1. Lấy customerId từ URL kiểm tra xem khách hàng đó có tồn tại và chưa có tài khoản
  const prefillCustomerId = normalizeObjectId(req.query.customerId)
  // 2.Hiển thị giao diện Pug
  return reply.view('register.pug', {
    user: req.user,
    error: null,
    form: {},
    prefillCustomerId: prefillCustomerId ? String(prefillCustomerId) : '',
    ...(await loadRegisterData(req))
  })
})
// Xử lý cấp tài khoản
fastify.post('/register', { preHandler: staff }, async (req, reply) => {
  // 1. Kết nối cơ sở dữ liệu MongoDB
  const db = fastify.mongo.db
  const body = req.body || {} //body: Lấy dữ liệu từ form.
  const isAdminUser = req.user.role === 'admin' //isAdminUser: Kiểm tra người đang đăng nhập có phải Admin không.
  // 2. Lấy thông tin từ form cấp tài khoản
  const username = String(body.username || '').trim()
  const password = String(body.password || '')
  const name = String(body.name || '').trim()
  const phone = String(body.phone || '').trim()
  // 3. lấy Thông tin riêng của tài khoản NHÂN VIÊN (tên trường khác với của khách hàng để khỏi trùng tên trong form)
  const staffEmail = String(body.staffEmail || '').trim()
  const staffBirthDate = String(body.staffBirthDate || '').trim()
  const staffAddress = String(body.staffAddress || '').trim()
  // 3.Xác định vai trò tài khoản được cấp: Admin có thể chọn role, nhân viên chỉ được cấp role = 'customer'.
  const role = isAdminUser ? body.role : 'customer'
  // 4.Hàm phụ trợ để hiển thị lại form với thông báo lỗi
  const fail = async message => reply.view('register.pug', {
    user: req.user,
    error: message,
    form: body,
    prefillCustomerId: '',
    ...(await loadRegisterData(req))
  })

  // 5. Kiểm tra dữ liệu nhập từ form .Kiểm tra vai trò tài khoản
  if (role !== 'user' && role !== 'customer') {
    return reply.status(400).send('❌ Vai trò tài khoản không hợp lệ')
  }
  // 6. Kiểm tra dữ liệu đầu vào nhập từ form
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
  // 7. Kiểm tra tên đăng nhập đã tồn tại chưa
  const existingUser = await db.collection('users').findOne({ username })
  if (existingUser) return fail('Tên đăng nhập đã tồn tại!')

  // 8. Xác định hồ sơ khách hàng cần liên kết
  let linkedCustomer = null //Khởi tạo biến lưu hồ sơ khách hàng cần liên kết.
  if (role === 'customer') {  //Nếu đang cấp tài khoản cho  khách hàng thì thực hiện xử lý sau đây:
    //Trường hợp 1: Chọn khách hàng có sẵn
    const linkId = normalizeObjectId(body.customerId)  //Lấy ID khách hàng từ form và chuẩn hóa thành ObjectId.
    if (linkId) {
      linkedCustomer = await db.collection('customers').findOne({ _id: linkId }) //Tìm hồ sơ khách hàng trong cơ sở dữ liệu MongoDB theo ID.
      if (!linkedCustomer) return fail('Không tìm thấy hồ sơ khách hàng đã chọn!')  //Kiểm tra hồ sơ có tồn tại không:
      if (linkedCustomer.userId) return fail('Khách hàng này đã có tài khoản đăng nhập!') //Kiểm tra khách hàng đã có tài khoản chưa:
      // Kiểm tra quyền nhân viên:
      if (!isAdminUser && !canActOnRecord(req, linkedCustomer)) {
        return reply.status(403).send('❌ Bạn chỉ được cấp tài khoản cho khách hàng do bạn phụ trách')
      }
      //Trường hợp 2: Tạo khách hàng mới,nếu không chọn khách hàng có sẵn thì phải nhập họ tên để tạo hồ sơ khách hàng mới.
    } else if (!name) {
      return fail('Vui lòng nhập họ tên khách hàng!')
    }
  } else if (!name) {
    return fail('Vui lòng nhập họ tên nhân viên!')  //Đối với trường hợp cấp tài khoản nhân viên:
  }
  // 9. Chuẩn bị dữ liệu tài khoản
  const displayName = name || (linkedCustomer && linkedCustomer.name) || username  // xác định tên hiển thị.
  const displayPhone = phone || (linkedCustomer && linkedCustomer.phone) || '' // xác định số điện thoại hiển thị.
  const hash = await bcrypt.hash(password, 10) //Mã hóa mật khẩu bằng bcrypt với 10 vòng lặp.
// 10. Tạo object tài khoản ,object chứa dữ liệu tài khoản trước khi lưu vào MongoDB.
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
  //tạo tài khoản trong mongo "users".
  const { insertedId: accountId } = await db.collection('users').insertOne(userDoc)
  //.11: Xử lý theo từng loại tài khoản
  if (role === 'user') {
    //11.1: Cấp tài khoản Nhân viên -> tự động khởi tạo hồ sơ nhân viên tương ứng
    await createEmployeeForUserAccount(accountId, { name: displayName, phone: displayPhone, email: staffEmail, birthDate: staffBirthDate, address: staffAddress })
  } else {
    //11.2: Cấp tài khoản Khách hàng -> liên kết (hoặc tạo mới) hồ sơ khách hàng
    // 11.2.1 :Trường hợp khách hàng đã có hồ sơ
    let customerDocId
    if (linkedCustomer) {
      customerDocId = linkedCustomer._id
      await db.collection('customers').updateOne({ _id: customerDocId }, { $set: { userId: accountId } })
    } 
    //11.2.2: Trường hợp khách hàng chưa có hồ sơ -> tạo mới hồ sơ khách hàng
    else {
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

    //11.3:Liên kết ngược từ tài khoản sang khách hàng
    await db.collection('users').updateOne({ _id: accountId }, { $set: { customerId: customerDocId } })
    await syncCustomerBirthdayReminder(customerDocId) //11.4:Đồng bộ nhắc sinh nhật khách hàng
    // 11.5:Tự tạo lịch nhắc: gửi thông báo thông tin tài khoản cho khách sau khi cấp tài khoản.
    try {
      //1: Xác định nhân viên phụ trách khách hàng
      const owner = await resolveOwner(db, customerDocId, req.user.id)
      //2: Tạo lịch nhắc tự động
      await createAutoReminder(db, {
        autoKey: `account-created:${accountId}`, //Khóa chống trùng
        customerId: customerDocId, //ID khách hàng
        dueDate: toLocalDateString(new Date()), //Ngày hẹn
        note: `Gửi thông báo thông tin sau khi tạo tài khoản: liên hệ khách hàng ${displayName} (SĐT ${displayPhone}) để gửi tên đăng nhập "${username}" và hướng dẫn đăng nhập / đổi mật khẩu.`,
        assignedTo: owner, //Nhân viên được giao lịch nhắc
        source: 'account-created' //Xác định nguồn tạo lịch
      })
      //3: Xử lý lỗi
    } catch (err) {
      fastify.log.error(err)
    }
  }

  // 12:Chuyển hướng sau khi cấp tài khoản
  reply.redirect(isAdminUser ? '/accounts' : '/customers')
})

// ================= QUẢN LÝ TÀI KHOẢN =================
// công dụng: Hiển thị danh sách tài khoản (admin xem tất cả, nhân viên chỉ xem của mình).
fastify.get('/accounts', { preHandler: [auth] }, async (req, reply) => {
  // 1. Kiểm tra quyền Admin
  if (req.user.role !== 'admin') {
    return reply.status(403).send(
      '❌ Bạn không có quyền xem danh sách tài khoản'
    )
  }

  // 2.Xác định tab vai trò cần hiển thị Nếu không hợp lệ hoặc không có thì mặc định là admin.
  const roleFilter = ALL_ROLES.includes(req.query.role) ? req.query.role : 'admin'
  // 3. Lấy danh sách tài khoản từ MongoDB theo vai trò đã xác định, sắp xếp theo tên.
  const accounts = await fastify.mongo.db
    .collection('users')
    .find({ role: roleFilter })
    .sort({ name: 1 })
    .toArray()
  // 4. Lấy danh sách tất cả nhân viên để hiển thị tên nhân viên phụ trách, trạng thái tạm vắng, cảnh báo thiếu nhân viên phụ.
  const allStaff = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).toArray()
  const nameById = new Map(allStaff.map(a => [a._id.toString(), a.name || a.username])) // Tạo Map lưu tên nhân viên theo ID
  const backupById = new Map(allStaff.map(a => [a._id.toString(), a.backupStaffId ? a.backupStaffId.toString() : ''])) //Tạo Map lưu nhân viên phụ
  const awayIds = new Set(allStaff.filter(a => !isStaffAvailable(a)).map(a => a._id.toString())) //Tạo danh sách nhân viên đang vắng
  // 4. Tạo Map để lưu tên nhân viên đang phụ trách tương ứng với tài khoản khách hàng(Chỉ thực hiện khi đang xem tab khách hàng).
  const ownerByAccountId = new Map()
  if (roleFilter === 'customer' && accounts.length) {
    const linked = await fastify.mongo.db.collection('customers')
      .find({ userId: { $in: accounts.map(a => a._id) } }, { projection: { userId: 1, assignedTo: 1, pendingReassign: 1 } }).toArray()
    for (const c of linked) {  // Duyệt qua từng hồ sơ khách hàng liên kết với tài khoản
      const ownerName = c.assignedTo ? (nameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? POOL_NAME : 'Chưa phân công')
      ownerByAccountId.set(c.userId.toString(), ownerName)
    }
  }
  //5.Xử lý dữ liệu trước khi hiển thị
  const accountsView = accounts.map(a => ({
    ...a,
    assignedStaffName: roleFilter === 'customer' ? (ownerByAccountId.get(a._id.toString()) || 'Chưa có hồ sơ khách') : '',
    // Nếu là nhân viên thì hiển thị tên nhân viên phụ, nếu không có hoặc không phải nhân viên thì hiển thị rỗng.
    backupStaffName: STAFF_ROLES.includes(a.role) && a.backupStaffId ? (nameById.get(a.backupStaffId.toString()) || 'Chưa rõ') : '',
    //Kiểm tra hai nhân viên phụ của nhau
    mutualBackup: STAFF_ROLES.includes(a.role) && !!a.backupStaffId && backupById.get(a.backupStaffId.toString()) === a._id.toString(),
    //Kiểm tra tình trạng nhân viên
    availability: STAFF_ROLES.includes(a.role) ? (awayIds.has(a._id.toString()) ? STAFF_AWAY : STAFF_AVAILABLE) : '',
    //Nếu có ngày kết thúc nghỉ (leaveTo) thì định dạng ngày để hiển thị.
    leaveToText: a.leaveTo ? formatDate(a.leaveTo) : '',
    //Kiểm tra nhân viên phụ có đang tạm vắng hay không
    backupAway: STAFF_ROLES.includes(a.role) && !!a.backupStaffId && awayIds.has(a.backupStaffId.toString()),
    //Kiểm tra nhân viên chưa có nv  phụ
    noBackup: a.role === 'user' && (!a.backupStaffId || !nameById.has(a.backupStaffId.toString()) || a.backupStaffId.toString() === a._id.toString()),
    // Kiểm tra mật khẩu đã được mã hóa hay chưa
    passwordStatus:
      typeof a.password === 'string' &&
      a.password.startsWith('$2')
        ? 'Đã mã hóa'
        : 'Mật khẩu thường'
  }))
  // 6. Trả về view accounts.pug với dữ liệu đã xử lý
  return reply.view('accounts.pug', {
    accounts: accountsView,
    user: req.user,
    roleFilter
  })
})

// ================= SỬA TÀI KHOẢN =================
//  công dụng:Hiển thị trang chỉnh sửa tài khoản.
fastify.get('/accounts/edit/:id', { preHandler: staff }, async (req, reply) => {
  //1. Lấy ID tài khoản từ URL và chuẩn hóa thành ObjectId
  const accountId = normalizeObjectId(req.params.id)
  //2. Tìm tài khoản trong cơ sở dữ liệu MongoDB theo ID
  const account = accountId
    ? await fastify.mongo.db.collection('users').findOne({ _id: accountId })
    : null
  //3. Kiểm tra tài khoản có tồn tại không
  if (!account) {
    return reply.status(404).send('❌ Không tìm thấy tài khoản')
  }
  //4.Kiểm tra quyền sửa tài khoản
  if (req.user.role === 'user' && String(account._id) !== String(req.user.id)) {
    return reply.status(403).send('❌ Nhân viên chỉ được sửa tài khoản của chính mình')
  }
  // Hiển thị form sửa
  return reply.view('account_edit.pug', await buildAccountEditView(req, account, {}))
})

//hàm phụ trợ để chuẩn bị dữ liệu để hiển thị giao diện chỉnh sửa tài khoản.
async function buildAccountEditView(req, account, extra) {
  const db = fastify.mongo.db
  const canSetBackup = req.user.role === 'admin' && STAFF_ROLES.includes(account.role) // Kiểm tra có được phép thiết lập nhân viên phụ không (chỉ admin mới được đặt nhân viên phụ cho nv)
  // Lấy danh sách nhân viên để hiển thị trong dropdown chọn nhân viên phụ (chỉ admin mới thấy)
  const staffList = canSetBackup
    ? await db.collection('users').find({ role: { $in: STAFF_ROLES }, _id: { $ne: account._id } }).sort({ name: 1 }).toArray()
    : []
  //Kiểm tra cảnh báo phụ của nhau
  let mutualWarning = ''
  //Nếu Admin được phép thiết lập người phụ và tài khoản đang có backupStaffId, hệ thống tìm tài khoản nhân viên phụ.
  if (canSetBackup && account.backupStaffId) {
    const b = await db.collection('users').findOne({ _id: account.backupStaffId })
    //Kiểm tra nhân viên phụ có đang chọn ngược lại tài khoản hiện tại làm người phụ hay không.
    if (b && b.backupStaffId && String(b.backupStaffId) === String(account._id)) {
      //Hệ thống tạo thông báo cảnh báo để Admin biết
      mutualWarning = `${b.name || b.username} cũng đang là nhân viên phụ của tài khoản này (phụ của nhau). Khi một người nghỉ, người còn lại sẽ không có ai thay thế.`
    }
  }
  //Trả dữ liệu về
  // Chỉ admin mới được đổi tên đăng nhập / đặt lại mật khẩu của tài khoản nhân viên (role user) và khách hàng (role customer)
  const canEditCredentials = req.user.role === 'admin' && ['user', 'customer'].includes(account.role)
  return { account, user: req.user, error: null, canSetBackup, canEditCredentials, staffList, mutualWarning, ...extra }
}


// đây là Route xử lý dữ liệu khi người dùng nhấn nút lưu trên form chỉnh sửa.
fastify.post('/accounts/edit/:id', { preHandler: staff }, async (req, reply) => {
  const { name, phone } = req.body //Lấy dữ liệu từ form
  //1. Lấy tài khoản cần sửa
  const accountId = normalizeObjectId(req.params.id)
  const account = accountId
    ? await fastify.mongo.db.collection('users').findOne({ _id: accountId })
    : null
  //2. Kiểm tra tài khoản có tồn tại không
  if (!account) {
    return reply.status(404).send('❌ Không tìm thấy tài khoản')
  }
  //3. Kiểm tra quyền sửa tài khoản
  if (req.user.role === 'user' && String(account._id) !== String(req.user.id)) {
    return reply.status(403).send('❌ Nhân viên chỉ được sửa tài khoản của chính mình')
  }

  // 4. Tạo dữ liệu cập nhật
  const updateData = {
    name: name || account.name,
    phone: phone || ''
  }

  // 4.1 Admin sửa tài khoản nhân viên / khách hàng: đổi tên đăng nhập và/hoặc đặt lại mật khẩu
  if (req.user.role === 'admin' && ['user', 'customer'].includes(account.role)) {
    const newUsername = String(req.body.username || '').trim()
    const newPassword = String(req.body.newPassword || '')
    const confirmPassword = String(req.body.confirmPassword || '')
    const fail = async message => reply.view('account_edit.pug', await buildAccountEditView(req, account, {
      error: message,
      account: { ...account, name: name || account.name, phone: phone || '', username: newUsername || account.username }
    }))

    if (newUsername && newUsername !== account.username) {
      if (newUsername.length < 3) return fail('Tên đăng nhập phải có ít nhất 3 ký tự!')
      if (/\s/.test(newUsername)) return fail('Tên đăng nhập không được chứa khoảng trắng!')
      const taken = await fastify.mongo.db.collection('users').findOne({ username: newUsername, _id: { $ne: account._id } })
      if (taken) return fail('Tên đăng nhập này đã tồn tại, vui lòng chọn tên khác!')
      updateData.username = newUsername
    }
    if (newPassword || confirmPassword) {
      if (newPassword.length < 6) return fail('Mật khẩu mới phải có ít nhất 6 ký tự!')
      if (newPassword !== confirmPassword) return fail('Mật khẩu xác nhận không khớp!')
      updateData.password = await bcrypt.hash(newPassword, 10)
    }
  }

  //5. Admin thiết lập nhân viên phụ
  if (req.user.role === 'admin' && STAFF_ROLES.includes(account.role)) {
    const backupId = await resolveBackupStaff(fastify.mongo.db, req.body.backupStaffId, account._id)
    updateData.backupStaffId = backupId
  }
  // 6. Cập nhật tài khoản trong cơ sở dữ liệu MongoDB
  await fastify.mongo.db
    .collection('users')
    .updateOne({ _id: accountId }, { $set: updateData })

  // 7.Đồng bộ thông tin sang hồ sơ khách hàng
  if (account.role === 'customer') {
    await fastify.mongo.db
      .collection('customers')
      .updateOne(
        { userId: accountId },
        { $set: { name: updateData.name, phone: updateData.phone } }
      )
  }

  // 8. Chuyển hướng sau khi lưu thành công: Admin về /accounts, nhân viên về /profile
  reply.redirect(req.user.role === 'admin' ? '/accounts' : '/profile')
})

// ================= XÓA TÀI KHOẢN =================
// chức năng xóa tài khoản đăng nhập (chỉ Admin): bàn giao khách của nhân viên bị xóa cho người phụ, giữ lại hồ sơ khách nếu xóa tài khoản khách.
fastify.get('/accounts/delete/:id', { preHandler: [auth] }, async (req, reply) => {
  //1 Kiểm tra quyền Admin
  if (req.user.role !== 'admin') {
    return reply.status(403).send(
      '❌ Chỉ Admin mới có quyền xóa tài khoản'
    )
  }
  //2. Ngăn chặn Admin tự xóa tài khoản đang đăng nhập
  if (req.params.id === String(req.user.id)) {
    return reply.status(400).send(
      '❌ Không thể tự xóa tài khoản đang đăng nhập'
    )
  }
  //3. Kiểm tra ID tài khoản
  const accountId = normalizeObjectId(req.params.id)
  if (!accountId) {
    return reply.status(400).send('❌ Mã tài khoản không hợp lệ')
  }
  // Lấy thông tin tài khoản trước khi xóa
  const removedAccount = await fastify.mongo.db.collection('users').findOne({ _id: accountId })
  //4. Xóa tài khoản khỏi cơ sở dữ liệu MongoDB
  await fastify.mongo.db
    .collection('users')
    .deleteOne({ _id: accountId })
  //5.Xử lý bàn giao khách hàng nếu xóa nhân viên
  if (removedAccount && STAFF_ROLES.includes(removedAccount.role)) {
    await handoverOnAccountRemoval(fastify.mongo.db, removedAccount, req.user)
  }

  // 6. Xóa liên kết tài khoản khách hàng nhưng giữ hồ sơ
  await fastify.mongo.db
    .collection('customers')
    .updateMany(
      { userId: accountId },
      { $unset: { userId: '' } }
    )
  // 7. Chuyển hướng về danh sách tài khoản
  reply.redirect('/accounts')
})

// ================= QUẢN LÝ NHÂN VIÊN (HỒ SƠ NHÂN SỰ) =================
// ==== API get hiển thị Danh sách nhân viên: tìm kiếm theo từ khóa (mã NV, tên, SĐT, email, địa chỉ, giới tính, chức vụ).=====
fastify.get('/employees', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  //1. lấy từ khóa tìm kiếm 
  const searchKeyword = String(req.query.keyword || '').trim().slice(0, 100) 
  // 2.tạo biểu thức tìm kiếm ,Hàm buildContainsRegex() tạo biểu thức chính quy (Regex) để tìm kiếm dữ liệu.
  const searchRegex = buildContainsRegex(searchKeyword) 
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
    birthText: e.birthDate ? formatBirthDate(e.birthDate) : (e.birthYear ? String(e.birthYear) : '')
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

//===== Hiển thị thông tin chi tiết của một nhân viên theo :id ======
fastify.get('/employees/detail/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const employeeId = normalizeObjectId(req.params.id)  // 1. Chuyển đổi id từ chuỗi sang ObjectId để truy vấn MongoDB
  //2. Tìm nhân viên theo id trong cơ sở dữ liệu MongoDB
  const employee = employeeId 
    ? await fastify.mongo.db.collection('employees').findOne({ _id: employeeId })
    : null
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. Lấy thông tin tài khoản liên kết với nhân viên (nếu có)
  const accountId = normalizeObjectId(employee.userId)
  // 4. Lấy thông tin tài khoản từ cơ sở dữ liệu MongoDB theo id của tài khoản liên kết với nhân viên
  const usersCol = fastify.mongo.db.collection('users')
  const accountById = accountId ? await usersCol.findOne({ _id: accountId }) : null
  const account = accountById || await usersCol.findOne({ employeeId: employee._id }) // 5. Nếu không tìm thấy tài khoản liên kết, tìm kiếm tài khoản theo employeeId
  // 6. Định dạng ngày bắt đầu làm việc và tính thâm niên của nhân viên
  const startDateText = employee.startDate ? formatDate(employee.startDate) : '' //formatDate(): Định dạng ngày bắt đầu làm việc.
  const seniority = formatSeniority(employee.startDate) //formatSeniority(): Tính thâm niên của nhân viên dựa trên ngày bắt đầu làm việc.
  //7.Tạo object thông tin hiển thị
  const info = {
    birthYearText: employee.birthDate && ageFromBirthDate(employee.birthDate) !== null
      ? `${formatBirthDate(employee.birthDate)} (${ageFromBirthDate(employee.birthDate)} tuổi)`
      : (employee.birthYear ? `${employee.birthYear} (${new Date().getFullYear() - Number(employee.birthYear)} tuổi)` : ''),
    startDateText: startDateText && seniority ? `${startDateText} (thâm niên ${seniority})` : startDateText,
    createdAtText: employee.createdAt ? new Date(employee.createdAt).toLocaleString('vi-VN') : '',
    accountRoleText: account ? (account.role === 'admin' ? 'Quản trị viên' : 'Nhân viên') : '',
    accountCreatedAtText: account && account.createdAt ? new Date(account.createdAt).toLocaleString('vi-VN') : ''
  }
  // 8.Hiển thị trang chi tiết
  return reply.view('employee_detail.pug', { employee, account, info, user: req.user })
})

// ==== Hiển thị form sửa hồ sơ nhân viên.====
// 1. chức năng lấy thông tin nhân viên và hiển thị lên form chỉnh sửa.
fastify.get('/employees/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  // 2. Tìm nhân viên theo id trong cơ sở dữ liệu MongoDB
  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. hiển thị form sửa 
  return reply.view('employee_edit.pug', {
    employee,
    user: req.user,
    genders: EMPLOYEE_GENDERS
  })
})

// [Công dụng] xử lý và Lưu sửa hồ sơ nhân viên sau khi sửa.
fastify.post('/employees/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const name = fieldValue(body.name)
  const birthDate = String(fieldValue(body.birthDate) || '').trim()
  const gender = fieldValue(body.gender)
  const phone = fieldValue(body.phone)
  const email = fieldValue(body.email)
  const startDate = fieldValue(body.startDate)
  const address = fieldValue(body.address)
  const note = fieldValue(body.note)
  // 2. Tìm nhân viên cần chỉnh sửa theo id trong cơ sở dữ liệu MongoDB
  const employee = await fastify.mongo.db.collection('employees').findOne({ _id: new ObjectId(req.params.id) })
  if (!employee) return reply.status(404).send('❌ Không tìm thấy nhân viên')
  // 3. Kiểm tra ngày sinh hợp lệ (không được ở tương lai)
  if (birthDate && !isValidBirthDate(birthDate)) return reply.status(400).send('❌ Ngày sinh không hợp lệ (không được ở tương lai)')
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
        position: EMPLOYEE_POSITION,
        startDate: startDate || '',
        address: address || '',
        note: note || ''
      }
    }
  )
  // 5. Sau khi lưu xong, chuyển hướng về trang danh sách nhân viên
  reply.redirect('/employees')
})

//==== Xóa hồ sơ nhân sự và tài khoản đăng nhập liên kết.=====
fastify.get('/employees/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const db = fastify.mongo.db
  const employeeId = normalizeObjectId(req.params.id)
  const employee = employeeId ? await db.collection('employees').findOne({ _id: employeeId }) : null
  if (!employee) return reply.redirect('/employees')

  // Tìm tài khoản nội bộ liên kết (theo userId trên hồ sơ hoặc employeeId trên tài khoản)
  const links = [{ employeeId: employee._id }]
  const userId = normalizeObjectId(employee.userId)
  if (userId) links.push({ _id: userId })
  const accounts = await db.collection('users').find({ $or: links, role: { $in: STAFF_ROLES } }).toArray()

  if (accounts.some(a => String(a._id) === String(req.user.id))) {
    return reply.status(400).send('❌ Không thể xóa nhân viên đang gắn với tài khoản bạn đang đăng nhập')
  }

  for (const account of accounts) {
    await db.collection('users').deleteOne({ _id: account._id })
    // Chuyển khách và công việc dang dở cho người khác (giống khi xóa tài khoản)
    await handoverOnAccountRemoval(db, account, req.user)
  }
  await db.collection('employees').deleteOne({ _id: employee._id })
  reply.redirect('/employees')
})

// ================= DASHBOARD =================
// [Công dụng] Trang tổng quan: khách có trang chủ riêng; nhân viên/admin thấy số khách, đơn đang xử lý, bảo hành sắp hết hạn, hàng sắp hết, số nhân viên.
fastify.get('/dashboard', { preHandler: [auth] }, async (req, reply) => {
  //1. Phân quyền khách hàng
  if (req.user.role === 'customer') {
    return reply.view('portal_home.pug', await buildCustomerPortalData(req))  //buildCustomerPortalData(req): Hàm lấy dữ liệu dành riêng cho khách hàng.
  }
  //2.Xác định phạm vi dữ liệu Admin có thể xem dữ liệu khách hàng và đơn hàng trên phạm vi toàn hệ thống.Nhân viên chỉ xem dữ liệu được phân công cho mình.
  const ownerScope = scopeFilter(req, 'assignedTo')
  const db = fastify.mongo.db // 3.Kết nối cơ sở dữ liệu MongoDB
  // 4. Sử dụng Promise.all để thực hiện nhiều truy vấn song song và lấy dữ liệu thống kê cho dashboard
  const [customerCount, openOrderCount, warranties, productCount, lowStockProducts, employeeCount] = await Promise.all([
    db.collection('customers').countDocuments(ownerScope),  //Đếm số lượng khách hàng
    db.collection('orders').countDocuments({ ...ownerScope, status: 'open' }), //Đếm đơn hàng đang xử lý
    db.collection('warranties').find(req.user.role === 'admin' ? {} : { assignedTo: normalizeObjectId(req.user.id) }).toArray(), //Lấy danh sách bảo hành
    db.collection('products').countDocuments({}), //Đếm tổng số sản phẩm
    db.collection('products').find({ stockQty: { $lte: LOW_STOCK_THRESHOLD } }).sort({ stockQty: 1 }).limit(5).toArray(), //Lấy 5 sản phẩm sắp hết hàng
    db.collection('employees').countDocuments({}) //Đếm tổng số nhân viên
  ])
  //5.Lọc danh sách bảo hành sắp hết hạn
  const expiringWarranties = warranties
    .filter(w => warrantyEffectiveStatus(w) === 'Còn bảo hành')
    .map(w => {
      const days = daysUntil(w.expiryDate)
      if (days === null || days < 0 || days > 30) return null
      return { ...w, daysUntilExpiration: days }
    })
    .filter(Boolean)
    .sort((a, b) => a.daysUntilExpiration - b.daysUntilExpiration)
  // 6. Tổng hợp dữ liệu Dashboard
  const dashboardStats = {
    customerCount,
    openOrderCount,
    warrantyCount: warranties.length,
    expiringWarranties,
    productCount,
    lowStockProducts,
    employeeCount
  }
  // 7. Trả về view dashboard.pug với dữ liệu thống kê
  return reply.view('dashboard.pug', { user: req.user, dashboardStats })
})
// ================= KHÁCH HÀNG (CUSTOMERS) =================
// Hiển thị danh sách khách hàng
fastify.get('/customers', { preHandler: staff }, async (req, reply) => {
  //1 Lấy từ khóa tìm kiếm và bộ lọc
  const searchKeyword = String(req.query.keyword || '').trim() //Lấy từ khóa tìm kiếm trên URL.
  const searchRegex = buildContainsRegex(searchKeyword) //Gọi hàm buildContainsRegex() để tạo biểu thức tìm kiếm.
  const showBirthdayOnly = req.query.filter === 'birthday' //Kiểm tra xem người dùng có chọn lọc khách hàng sinh nhật trong tháng hay không.
  // Chỉ admin: lọc các khách chưa có nhân viên chăm sóc (nhân viên không nhìn thấy khách chưa phân công)
  const showUnassignedOnly = req.query.filter === 'unassigned' && req.user.role === 'admin'

  //2.Xác định khách hàng mà nhân viên được phép xem
  const myId = normalizeObjectId(req.user.id) //Lấy ID của tài khoản hiện tại và chuẩn hóa thành ObjectId.
  const coveredIds = req.user.role === 'admin' ? [] : await getCoveredStaffIds(fastify.mongo.db, myId) //Gọi hàm getCoveredStaffIds() để lấy danh sách ID nhân viên phụ thuộc vào nhân viên hiện tại.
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
  if (showBirthdayOnly) customers = customers.filter(c => isBirthdayThisMonth(c.birthDate))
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
    assignedToName: c.assignedTo ? (staffNameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? POOL_NAME : 'Chưa phân công'),
    backupStaffName: (c.assignedTo && backupOfOwner.get(c.assignedTo.toString()))
      ? (staffNameById.get(backupOfOwner.get(c.assignedTo.toString())) || 'Chưa rõ') : '',
    // Chỉ là nhân viên phụ (không phải chuyên quản): xem được, chưa được sửa
    isBackupOnly: req.user.role !== 'admin' && String(c.assignedTo || '') !== String(req.user.id),
    isBirthdayMonth: isBirthdayThisMonth(c.birthDate),
    noStaff: !c.assignedTo // chưa có nhân viên chăm sóc -> huy hiệu đỏ
  }))
  // 10.Trả về view customers.pug với dữ liệu đã xử lý
  return reply.view('customers.pug', {
    customers: customersView, user: req.user, searchKeyword,
    showBirthdayOnly, showUnassignedOnly
  })
})

// [Công dụng] Hiển thị form thêm khách hàng.
fastify.get('/customers/add', { preHandler: staff }, async (req, reply) => {
  // Lấy danh sách nhân viên để hiển thị trong dropdown chọn chuyên quản khi thêm khách hàng mới
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
  // Trả về view customer_add.pug với dữ liệu người dùng hiện tại và danh sách nhân viên
  return reply.view('customer_add.pug', {
    user: req.user, staffList
  })
})

// [Công dụng] Lưu khách hàng mới và tạo ngay lịch nhắc sinh nhật nếu sinh nhật trong tháng này.
fastify.post('/customers/add', { preHandler: staff }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body //1. Lấy dữ liệu từ form gửi lên
  const primaryId = assignedTo ? normalizeObjectId(assignedTo) : normalizeObjectId(req.user.id) //2. Xác định nhân viên chuyên quản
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
  await syncCustomerBirthdayReminder(inserted.insertedId)
  reply.redirect('/customers') //5. Chuyển hướng về danh sách khách hàng sau khi thêm thành công
})

// [Công dụng] Hiển thị form sửa khách (kiểm tra quyền; nhân viên không tự đổi người phụ trách).
fastify.get('/customers/edit/:id', { preHandler: staff }, async (req, reply) => {
  // 1. Tìm khách hàng theo id trong cơ sở dữ liệu MongoDB
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng') // 2.truy vấn khách 
  // 3. Kiểm tra quyền truy cập khách hàng: Admin có quyền sửa tất cả; nhân viên chỉ sửa khách được phân công cho mình.
  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }
  //4. Lấy danh sách nhân viên để phục vụ form.
  const staffList = await fastify.mongo.db.collection('users').find({ role: { $in: STAFF_ROLES } }).sort({ name: 1 }).toArray()
  // 5. Trả về view customer_edit.pug với dữ liệu khách hàng, danh sách nhân viên và thông tin người dùng hiện tại
  return reply.view('customer_edit.pug', {
    customer, staffList, user: req.user,
    // Khách đã có chuyên quản: chỉ admin đổi trực tiếp, nhân viên phải gửi yêu cầu bàn giao
    lockAssignee: req.user.role !== 'admin' && !!customer.assignedTo
  })
})

// [Công dụng] Lưu sửa khách và cập nhật lại lịch nhắc sinh nhật.
fastify.post('/customers/edit/:id', { preHandler: staff }, async (req, reply) => {
  const { customerCode, name, phone, email, address, birthDate, assignedTo, note } = req.body // 1. Lấy dữ liệu từ form gửi lên
  // 2. Tìm khách hàng theo id trong cơ sở dữ liệu MongoDB
  const existing = await fastify.mongo.db.collection('customers').findOne({ _id: new ObjectId(req.params.id) })
  if (!existing) return reply.status(404).send('❌ Không tìm thấy khách hàng') //3.Kiểm tra tồn tại
  //4.Kiểm tra quyền
  if (!canAccessCustomer(req, existing)) {
    return reply.status(403).send('❌ Bạn không có quyền sửa khách hàng này')
  }

  //5. Xác định người phụ trách mới: nếu là nhân viên và khách đã có chuyên quản, giữ nguyên; nếu là admin hoặc khách chưa có chuyên quản, cho phép đổi.
  const lockAssignee = req.user.role !== 'admin' && !!existing.assignedTo
  const newAssignedTo = lockAssignee ? existing.assignedTo : (assignedTo ? normalizeObjectId(assignedTo) : null)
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
  await syncCustomerBirthdayReminder(req.params.id)
  reply.redirect('/customers') //7. Chuyển hướng về danh sách khách hàng sau khi lưu thành công
})

// [Công dụng] Xóa khách (chỉ Admin) cùng toàn bộ dữ liệu liên quan
fastify.get('/customers/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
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
fastify.get('/customers/detail/:id', { preHandler: staff }, async (req, reply) => {
  await generateWarrantyExpiryReminders() // làm mới số ngày bảo hành còn lại trong lịch nhắc
  //1.Tìm khách hàng
  const customerId = new ObjectId(req.params.id)
  const customer = await fastify.mongo.db.collection('customers').findOne({ _id: customerId })
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')

  //2. Kiểm tra quyền xem hồ sơ
  const assignedStaff = customer.assignedTo
    ? await fastify.mongo.db.collection('users').findOne({ _id: customer.assignedTo })
    : null
  //điều kiện xác định người đang xem có phải nhân viên phụ của chuyên quản hay không.
  const isBackupViewer = req.user.role !== 'admin' && !canAccessCustomer(req, customer) &&
    !!assignedStaff && !!assignedStaff.backupStaffId && assignedStaff.backupStaffId.toString() === String(req.user.id)
  if (!canAccessCustomer(req, customer) && !isBackupViewer) {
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
  //8.Render trang chi tiết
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
// [Công dụng] Ghi nhận hoạt động chăm sóc khách hàng ,Chức năng này cho phép nhân viên ghi lại những hoạt động chăm sóc khách hàng như:Gọi điện,Nhắn tin Zalo,Gặp trực tiếp...
fastify.post('/customers/:id/activities', { preHandler: staff }, async (req, reply) => {
  const customerId = normalizeObjectId(req.params.id)  //1.lấy ID khách hàng từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB.
  //2. Tìm khách hàng theo ID trong cơ sở dữ liệu MongoDB
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null 
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng')
  //3.Kiểm tra quyền thao tác
  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }
  //4. Lấy dữ liệu từ form gửi lên
  const { type, note } = req.body
  //5.Kiểm tra và lưu hoạt động
  if (String(note || '').trim()) {
    await logActivity(fastify.mongo.db, {
      customerId,
      type: ACTIVITY_TYPES.includes(type) ? type : 'Khác',
      note: String(note).trim(),
      userId: req.user.id
    })
  }
  //6. Chuyển hướng về trang chi tiết khách hàng sau khi ghi nhận hoạt động thành công
  reply.redirect(`/customers/detail/${req.params.id}`)
})

// ================= NHẮC LỊCH CHĂM SÓC KHÁCH HÀNG (REMINDERS) =================
// [Công dụng] tạo lịch nhắc chăm sóc/gọi lại khách thủ công với ngày hẹn.
fastify.post('/customers/:id/reminders', { preHandler: staff }, async (req, reply) => {
  const customerId = normalizeObjectId(req.params.id) // 1. Lấy ID khách hàng từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB
  // 2. Tìm khách hàng theo ID trong cơ sở dữ liệu MongoDB
  const customer = customerId ? await fastify.mongo.db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(404).send('❌ Không tìm thấy khách hàng') //
  // 3. Kiểm tra quyền thao tác trên khách hàng: Admin có quyền thao tác tất cả; nhân viên chỉ thao tác trên khách được phân công cho mình.
  if (!canAccessCustomer(req, customer)) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên khách hàng này')
  }
  // 4. Lấy dữ liệu từ form gửi lên và lưu nhắc việc nếu có ngày hẹn
  const { dueDate, note } = req.body
  //5.Xác định nhân viên phụ trách lịch nhắc
  if (dueDate) {
    const owner = customer.assignedTo || normalizeObjectId(req.user.id)
    // 6. Lưu nhắc việc vào cơ sở dữ liệu MongoDB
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
  // 7. Chuyển hướng về trang chi tiết khách hàng sau khi lưu nhắc việc thành công
  reply.redirect(`/customers/detail/${req.params.id}`)
})
// [Công dụng] Hiển thị danh sách lịch nhắc
fastify.get('/reminders', { preHandler: staff }, async (req, reply) => {
  await generateWarrantyExpiryReminders() // cập nhật lịch bảo hành sắp hết hạn trước khi hiển thị
  // 1.kiem tra  trạng thái lịch nhắc: "Đã hoàn thành" hay "Chờ thực hiện"
  const showDone = req.query.filter === 'done'
  // 2. Xác định phạm vi quyền truy cập: Admin có thể xem tất cả; nhân viên chỉ xem lịch nhắc được phân công cho mình.
  const filter = { ...scopeFilter(req, 'assignedTo') } //Tạo điều kiện truy vấn theo nhân viên phụ trách.
  filter.status = showDone ? 'Đã hoàn thành' : 'Chờ thực hiện'  //Nếu showDone = true, chỉ lấy lịch đã hoàn thành.Nếu showDone = false, chỉ lấy lịch chờ thực hiện.
  // 3. Lọc theo giai đoạn chăm sóc
  const stageKeys = Object.keys(REMINDER_STAGES) //Lấy danh sách tên các thuộc tính trong object REMINDER_STAGES.
  const stage = stageKeys.includes(req.query.stage) || req.query.stage === 'other' ? req.query.stage : '' //Kiểm tra giá trị giai đoạn trên URL có nằm trong danh sách hợp lệ không.

  // 4. Xác định khoảng thời gian
  const ranges = reminderPeriodRanges()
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
    ...stageKeys.map(k => ({ key: k, label: REMINDER_STAGES[k].label, bg: REMINDER_STAGES[k].bg, color: REMINDER_STAGES[k].color, count: stageCounts[k] })),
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
    const days = daysUntil(r.dueDate)
    return {
      ...r,
      dueDateText: formatDate(r.dueDate),
      customer: r.customerId ? customerById.get(r.customerId.toString()) : null,
      stage: REMINDER_STAGES[r.source] || null,
      isOverdue: r.status !== 'Đã hoàn thành' && days !== null && days < 0
    }
  })
  //15. Trả về view reminders.pug với dữ liệu đã xử lý
  return reply.view('reminders.pug', { reminders: remindersView, user: req.user, showDone, stage, stageTabs, period, periodTabs })
})
// [Công dụng] Danh sách hình thức chăm sóc ( gọi điện , SMS/Zalo, Khác) để hiển thị trong form hoàn thành lịch nhắc.
const CARE_METHODS = [
  { value: 'Gọi điện', activityType: 'Gọi điện tư vấn' },
  { value: 'SMS/Zalo', activityType: 'Nhắn tin/Zalo' },
  { value: 'Khác', activityType: 'Khác' }
]

// [Công dụng] Kiểm tra đường dẫn quay lại hợp lệ, nếu không hợp lệ thì mặc định về /reminders. Đường dẫn hợp lệ là: /reminders, /reminders?..., /customers/detail/:id (id là ObjectId 24 ký tự).
const REMINDER_BACK_PATTERN = /^\/(reminders(\?[A-Za-z0-9=&_-]*)?|customers\/detail\/[a-f0-9]{24})$/ //Khai báo biểu thức chính quy 

// [Công dụng] Kiểm tra đường dẫn 'back' hợp lệ, không hợp lệ thì về /reminders.
function reminderBackPath(value) {
  const v = String(value || '')
  return REMINDER_BACK_PATTERN.test(v) ? v : '/reminders'
}

// [Công dụng] Đánh dấu hoàn thành lịch nhắc
fastify.post('/reminders/done/:id', { preHandler: staff }, async (req, reply) => {
  //Khởi tạo dữ liệu
  const db = fastify.mongo.db //1. Kết nối cơ sở dữ liệu MongoDB
  const body = req.body || {} //2. Lấy dữ liệu từ form gửi lên
  const back = reminderBackPath(body.back) //3. Kiểm tra đường dẫn quay lại hợp lệ, nếu không hợp lệ thì mặc định về /reminders
  //4. Tìm lịch nhắc theo ID trong cơ sở dữ liệu MongoDB
  const id = normalizeObjectId(req.params.id)
  const reminder = id ? await db.collection('reminders').findOne({ _id: id }) : null
  if (!reminder) return reply.status(404).send('❌ Không tìm thấy lịch nhắc')
  //5. Tìm khách hàng liên quan
  const customer = reminder.customerId ? await db.collection('customers').findOne({ _id: reminder.customerId }) : null
  //6.Kiểm tra quyền hoàn thành lịch 
  if (!(canActOnRecord(req, reminder) || (customer && canAccessCustomer(req, customer)))) {
    return reply.status(403).send('❌ Bạn không có quyền thao tác trên lịch nhắc này')
  }
  //7.Kiểm tra lịch đã hoàn thành chưa.Nếu lịch đã hoàn thành thì chuyển hướng về trang trước.
  if (reminder.status === REMINDER_STATUSES[1]) return reply.redirect(back)
  //8.Bắt buộc chọn hình thức chăm sóc
  const method = CARE_METHODS.find(m => m.value === body.method)
  if (!method) return reply.status(400).send('❌ Vui lòng chọn hình thức chăm sóc (Gọi điện, SMS/Zalo hoặc Khác) trước khi đánh dấu xong')

  // 9. Cập nhật trạng thái lịch nhắc thành "Đã hoàn thành" và lưu thông tin hoàn thành
  const result = await db.collection('reminders').updateOne(
    { _id: reminder._id, status: { $ne: REMINDER_STATUSES[1] } },
    { $set: {
      status: REMINDER_STATUSES[1],
      completedAt: new Date(),
      completedBy: normalizeObjectId(req.user.id),
      completionMethod: method.value
    } }
  )
  // 10.Kiểm tra kết quả cập nhật
  if (result.modifiedCount === 0) return reply.redirect(back)

  // 11. Ghi lịch sử chăm sóc khách hàng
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
  // 12. Chuyển hướng về trang trước sau khi hoàn thành lịch nhắc thành công
  reply.redirect(back)
})

// [Công dụng] Xóa một lịch nhắc.
fastify.get('/reminders/delete/:id', { preHandler: staff }, async (req, reply) => {
  await fastify.mongo.db.collection('reminders').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/reminders')
})

// ================= SẢN PHẨM / KHO ĐIỆN THOẠI (PRODUCTS) =================
// [Công dụng] Hiển thị danh sách sản phẩm
fastify.get('/products', { preHandler: [auth] }, async (req, reply) => { // 1.Kiểm tra đăng nhập
  const searchKeyword = String(req.query.keyword || '').trim() //2. lấy từ khóa tìm kiếm
  const searchRegex = buildContainsRegex(searchKeyword) //3. Tạo biểu thức tìm kiếm
  // 4. Tạo điều kiện tìm kiếm
  const filter = {}
  if (searchRegex) {
    filter.$or = [{ name: searchRegex }, { sku: searchRegex }, { brand: searchRegex }, { category: searchRegex }]
  }
  // 5.Lọc sản phẩm sắp hết hàng
  const showLowStockOnly = req.query.filter === 'lowstock' && req.user.role !== 'customer'
  if (showLowStockOnly) filter.stockQty = { $lte: LOW_STOCK_THRESHOLD }
  //6.Truy vấn MongoDB
  const products = await fastify.mongo.db.collection('products').find(filter).sort({ createdAt: -1 }).toArray()
  //7.Hiển thị giao diện
  return reply.view('products.pug', { products, user: req.user, searchKeyword, showLowStockOnly })
})

// [Công dụng] Chi tiết sản phẩm: tên, mã, bảo hành, loại, hãng, màu.
fastify.get('/products/detail/:id', { preHandler: [auth] }, async (req, reply) => { // 1. Lấy ID sản phẩm từ URL
  const productId = normalizeObjectId(req.params.id) //2. kiểm tra và chuyển ID hợp lệ thành MongoDB ObjectId.
  // 3. Truy vấn sản phẩm theo ID trong cơ sở dữ liệu MongoDB
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  return reply.view('product_detail.pug', { product, user: req.user }) // 4.Hiển thị chi tiết sản phẩm
})

// [Công dụng] Hiển thị form thêm sản phẩm (chỉ Admin).
fastify.get('/products/add', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  // 1. Trả về view product_add.pug với dữ liệu người dùng hiện tại và danh sách hãng, loại, kiểu sản phẩm
  return reply.view('product_add.pug', { user: req.user, brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, productTypes: PRODUCT_TYPES })
})

// [Công dụng] Lưu sản phẩm mới, tự sinh mã SP nếu để trống.
fastify.post('/products/add', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const data = parseProductFields(body) // 2. Chuẩn hóa dữ liệu sản phẩm
  // 4. Lưu sản phẩm mới vào cơ sở dữ liệu MongoDB, tự sinh mã SP nếu để trống
  await fastify.mongo.db.collection('products').insertOne({
    ...data,
    sku: data.sku || `SP-${Date.now().toString().slice(-6)}`, // 3. Tự sinh mã SP nếu để trống
    createdAt: new Date()
  })
  // 5. Chuyển hướng về danh sách sản phẩm sau khi thêm thành công
  reply.redirect('/products')
})

// [Công dụng] Hiển thị form sửa sản phẩm (chỉ Admin).
fastify.get('/products/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => { 
  const productId = normalizeObjectId(req.params.id) //1. Lấy ID sản phẩm từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB
  // 2. Truy vấn sản phẩm theo ID trong cơ sở dữ liệu MongoDB
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  // 3. Trả về view product_edit.pug với dữ liệu sản phẩm, người dùng hiện tại và danh sách hãng, loại, kiểu sản phẩm
  return reply.view('product_edit.pug', { product, user: req.user, brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, productTypes: PRODUCT_TYPES })
})

// [Công dụng] Lưu sửa sản phẩm, không ghi đè mã SP bằng chuỗi rỗng.
fastify.post('/products/edit/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const updateSet = parseProductFields(body) // 2. Chuẩn hóa dữ liệu sản phẩm
  // lọc : Nếu mã sản phẩm bị bỏ trống thì xóa thuộc tính sku khỏi dữ liệu cập nhật.
  if (!updateSet.sku) delete updateSet.sku
  // 3. Cập nhật sản phẩm trong cơ sở dữ liệu MongoDB
  await fastify.mongo.db.collection('products').updateOne(
    { _id: new ObjectId(req.params.id) },
    {
      $set: updateSet,
      $unset: { status: '' }
    }
  )
  // 4. Chuyển hướng về danh sách sản phẩm sau khi lưu thành công
  reply.redirect('/products')
})

// ----- NHẬP SẢN PHẨM TỪ FILE EXCEL (chỉ Admin) -----
// [Công dụng] Khai báo các biến cấu hình
const PRODUCT_IMPORT_OPTIONS = { brands: PRODUCT_BRANDS, categories: PRODUCT_CATEGORIES, types: PRODUCT_TYPES } //	Cung cấp danh sách hãng, danh mục, loại sản phẩm cho chức năng đọc Excel.
const IMPORT_ERRORS_SHOWN = 100 //	Giới hạn số lỗi hiển thị sau khi nhập là 100.
const IMPORT_HISTORY_MAX_ERRORS = 500           // số dòng lỗi tối đa lưu kèm mỗi bản ghi lịch sử
const IMPORT_FILES_DIR = path.join(__dirname, 'import_files') // Xác định thư mục lưu file Excel gốc.
const IMPORT_MODE_ADD = 'add'                   // Chế độ cộng dồn tồn kho.
const IMPORT_MODE_OVERWRITE = 'overwrite'       // Chế độ ghi đè tồn kho.
const IMPORT_MODE_LABELS = { [IMPORT_MODE_ADD]: 'Cộng dồn', [IMPORT_MODE_OVERWRITE]: 'Ghi đè' } // nhãn hiển thị trên form

// [Công dụng] Chuyển dung lượng file từ Byte sang KB hoặc MB để dễ hiển thị.
function formatFileSize(bytes) {
  const n = Number(bytes || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}
// [Công dụng]Tạo mã sản phẩm tự động và kiểm tra mã đó đã tồn tại trong MongoDB hay chưa.
async function generateUniqueSku(col, seed) {
  let n = Number(seed) //Bước 1: Nhận giá trị khởi tạo
  for (;;) {
    const sku = `SP-${String(n).slice(-6)}` //Bước 2: Tạo mã sản phẩm theo định dạng SP-xxxxxx
    if (!(await col.findOne({ sku }, { projection: { _id: 1 } }))) return sku  //Bước 3: Kiểm tra trùng mã, Nếu mã chưa tồn tại Trả về mã sản phẩm hợp lệ.
    n++ //Bước 4: Nếu mã đã tồn tại,Tăng số lên 1 và quay lại kiểm tra.
  }
}

// [Công dụng] Hiển thị trang nhập sản phẩm từ Excel.
fastify.get('/products/import', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  // 1 . Trả về view products_import.pug với dữ liệu người dùng hiện tại, kết quả nhập, lỗi và chế độ nhập mặc định là cộng dồn.
  return reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: IMPORT_MODE_ADD })
})

// [Công dụng] Tạo và tải file Excel mẫu để Admin nhập dữ liệu sản phẩm.
fastify.get('/products/import/template', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const buffer = await buildProductTemplate(PRODUCT_IMPORT_OPTIONS) // 1. Tạo file Excel
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') // 2. Thiết lập kiểu file
    .header('Content-Disposition', 'attachment; filename="mau_nhap_san_pham.xlsx"') // 3. Thiết lập tên file khi tải về
    .send(Buffer.from(buffer)) // 4. Gửi file Excel mẫu về trình duyệt để tải về
})
// [Công dụng] Xử lý file Excel: đọc, thêm mới hoặc cập nhật từng dòng, xử lý tồn kho theo chế độ, lưu file gốc và ghi lịch sử nhập kèm tồn kho trước/sau.
fastify.post('/products/import', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  // 1. Khởi tạo chế độ nhập mặc định là cộng dồn tồn kho
  let importMode = IMPORT_MODE_ADD 
  // 2. Hàm hiển thị lại form nhập sản phẩm với dữ liệu bổ sung (kết quả, lỗi, chế độ nhập)
  const show = extra => reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: importMode, ...extra })
  // 3.Nhận và kiểm tra file Excel
  let file
  try {
    file = await req.file()
  } catch (err) {
    return show({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  }
  if (!file) return show({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  // 4. Kiểm tra định dạng file: chỉ chấp nhận file Excel định dạng .xlsx
  if (!/\.xlsx$/i.test(file.filename || '')) return show({ error: 'Chỉ hỗ trợ file Excel định dạng .xlsx (Lưu dạng: Excel Workbook).' })
  // 5. Chuyển file Excel thành buffer để xử lý
  let buffer
  try {
    buffer = await file.toBuffer()
  } catch (err) {
    return show({ error: 'File quá lớn (tối đa 5MB).' })
  }

  //6. Xác định Admin muốn nhập theo chế độ nào.
  const modeField = file.fields && file.fields.mode
  if (modeField && modeField.value === IMPORT_MODE_OVERWRITE) importMode = IMPORT_MODE_OVERWRITE
  // 7. Đọc file Excel và chuyển thành dữ liệu sản phẩm.
  let parsed
  try {
    parsed = await parseProductsWorkbook(buffer, PRODUCT_IMPORT_OPTIONS)
  } catch (err) {
    fastify.log.error(err)
    return show({ error: 'Không đọc được file. Hãy chắc chắn đây là file .xlsx hợp lệ (nên dùng file mẫu).' })
  }
  if (parsed.fatal) return show({ error: parsed.fatal })

  // 8.Lưu file Excel gốc
  const storedName = `${crypto.randomUUID()}.xlsx`
  let fileSaved = false
  try {
    await fs.promises.mkdir(IMPORT_FILES_DIR, { recursive: true })
    await fs.promises.writeFile(path.join(IMPORT_FILES_DIR, storedName), buffer)
    fileSaved = true
  } catch (err) {
    fastify.log.error(err)
  }
  // 9. Kết nối MongoDB và xử lý từng dòng sản phẩm trong file Excel
  const col = fastify.mongo.db.collection('products')
  const errors = [...parsed.errors]
  const changes = []   // chi tiết từng dòng đã xử lý: để xem lại tồn kho trước/sau
  let created = 0
  let updated = 0
  let skuSeed = Date.now()
  //10 Duyệt từng dòng Excel và tìm sản phẩm trùng theo Tên + Màu (không phân biệt hoa/thường). Nếu tìm thấy thì cập nhật, nếu không thì tạo mới. Chỉ cập nhật tồn kho khi ô "Tồn kho" trong file có giá trị.
  for (const { rowNumber, data } of parsed.rows) {
    try {
      // Tìm sản phẩm đã có theo Tên + Màu (không phân biệt hoa/thường)
      const nameRegex = new RegExp(`^${escapeRegex(data.name)}$`, 'i')
      const colorFilter = data.color
        ? { color: data.color }
        : { $or: [{ color: { $exists: false } }, { color: '' }] }
      const existing = await col.findOne({ name: nameRegex, ...colorFilter })
      // 11. Nếu sản phẩm đã tồn tại: Cập nhật sản phẩm
      if (existing) {
        const before = Number(existing.stockQty || 0) //11.1 . Lấy số lượng tồn kho hiện tại
        const { stockQty: fileQty, ...otherFields } = data //11.2 . Tách số lượng tồn kho từ dữ liệu Excel
        const update = { $set: { ...otherFields, updatedAt: new Date() }, $unset: { status: '' } } //11.3 Tạo dữ liệu cập nhật
        let after = before //11.4 . Khởi tạo biến after để lưu số lượng tồn kho sau khi cập nhật
        // 11.4. Xử lý số lượng tồn kho
        if (fileQty !== undefined) {
          if (importMode === IMPORT_MODE_ADD) {
            if (fileQty) update.$inc = { stockQty: fileQty } //11.4.1 Chế độ cộng dồn
            after = before + fileQty
          } else {
            update.$set.stockQty = fileQty //11.4.2 Chế độ ghi đè
            after = fileQty
          }
        }
        // 11.5. Cập nhật sản phẩm trong cơ sở dữ liệu MongoDB
        await col.updateOne({ _id: existing._id }, update)
        updated++  // Tăng số lượng sản phẩm cập nhật
        //11.6 Ghi lại lịch sử thay đổi
        changes.push({
          rowNumber, action: 'updated', sku: existing.sku || '', name: existing.name,
          color: existing.color || '', stockBefore: before, stockAfter: after
        })
        //12. Nếu sản phẩm chưa tồn tại: Tạo sản phẩm mới
      } else {
        const sku = await generateUniqueSku(col, skuSeed++)
        //12.1Tạo đối tượng sản phẩm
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
        // 12.2 Lưu sản phẩm mới vào cơ sở dữ liệu MongoDB
        await col.insertOne(doc)
        created++  //Tăng số lượng sản phẩm thêm mới
        //12.3 Ghi lại lịch sử thay đổi
        changes.push({
          rowNumber, action: 'created', sku, name: doc.name,
          color: doc.color || '', stockBefore: 0, stockAfter: doc.stockQty
        })
      }
      //12.4 Bắt lỗi trong quá trình nhập từng dòng
    } catch (err) {
      fastify.log.error(err)
      errors.push({ rowNumber, message: 'Lỗi hệ thống khi lưu dòng này' })
    }
  }
  //12.5 Sắp xếp danh sách lỗi
  errors.sort((a, b) => a.rowNumber - b.rowNumber)

  // [công dụng] : LƯU LỊCH SỬ NHẬP EXCEL
  let historyId = null //1.Khởi tạo ID lịch sử
  try {
    // 2. Ghi dữ liệu vào MongoDB ,Lưu thông tin về mỗi lần nhập Excel vào collection product_imports.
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
    //3. Nếu lưu lịch sử thất bại thì chỉ ghi log, không hủy kết quả nhập sản phẩm đã hoàn thành.
  } catch (err) {
    fastify.log.error(err)
  }
  //4. Hiển thị kết quả nhập Excel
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
//====QUẢN LÝ LỊCH SỬ NHẬP SẢN PHẨM====
// [Công dụng] Danh sách lịch sử các lần nhập Excel (chỉ Admin).
fastify.get('/products/import/history', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const HISTORY_LIMIT = 200 // Lấy danh sách tối đa 200 lần nhập Excel gần nhất
  // 1. Truy cập collection lưu lịch sử nhập.
  const list = await fastify.mongo.db.collection('product_imports')
    .find({}, { projection: { changes: 0, errors: 0 } })
    .sort({ createdAt: -1 })
    .limit(HISTORY_LIMIT)
    .toArray()
  // 2. Chuyển đổi dữ liệu lịch sử trước khi gửi sang giao diện.
  const imports = list.map(i => ({
    ...i,
    id: i._id.toString(),
    createdAtText: formatDateTime(i.createdAt),
    modeText: IMPORT_MODE_LABELS[i.mode] || 'Ghi đè',
    sizeText: formatFileSize(i.fileSize),
    hasFile: !!i.storedName
  }))
  // 3. Truyền dữ liệu sang giao diện products_import_history.pug.
  return reply.view('products_import_history.pug', { user: req.user, imports, historyLimit: HISTORY_LIMIT })
})

// [Công dụng] Chi tiết một lần nhập: dòng đã xử lý, lỗi, tồn kho trước/sau.
fastify.get('/products/import/history/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const id = normalizeObjectId(req.params.id) // 1. Lấy ID lịch sử từ URL.
  // 2. Tìm bản ghi trong MongoDB.
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')
  // chuyển đổi và bổ sung dữ liệu lịch sử nhập Excel (record) thành một đối tượng mới có tên imp để truyền sang giao diện Pug hiển thị chi tiết lịch sử nhập kho.
  const imp = { // Khởi tạo đối tượng imp
    ...record, //Sao chép dữ liệu record
    id: record._id.toString(), //Chuyển ObjectId thành chuỗi
    createdAtText: formatDateTime(record.createdAt), //Định dạng ngày giờ
    modeText: IMPORT_MODE_LABELS[record.mode] || 'Ghi đè', //Chuyển mã chế độ nhập thành tên hiển thị
    sizeText: formatFileSize(record.fileSize), //Định dạng dung lượng file
    hasFile: !!record.storedName, //Kiểm tra file gốc có tồn tại trong bản ghi hay không
    errors: record.errors || [], //Đảm bảo errors luôn là mảng
    changes: record.changes || [], //Đảm bảo changes luôn là mảng
    moreErrors: Math.max(0, (record.skipped || 0) - (record.errors || []).length) //Tính số lỗi chưa được lưu chi tiết
  }
  //3. Hiển thị trang chi tiết lịch sử nhập.
  return reply.view('products_import_history_detail.pug', { user: req.user, imp })
})
// [Công dụng]Tải lại file Excel gốc
fastify.get('/products/import/history/:id/download', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  const id = normalizeObjectId(req.params.id) //1.Chuyển ID nhận được từ URL thành ObjectId hợp lệ của MongoDB.
  //2.Tìm bản ghi lịch sử nhập Excel tương ứng trong MongoDB.
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  //3.Kiểm tra có tìm thấy bản ghi lịch sử nhập Excel hay không.
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')
  //4.Kiểm tra bản ghi lịch sử nhập có lưu tên file Excel gốc hay không.
  if (!record.storedName) return reply.status(404).send('❌ Lần nhập này không có file đính kèm')
  // 5.Tạo đường dẫn đầy đủ đến file Excel cần tải xuống.
  const filePath = path.join(IMPORT_FILES_DIR, path.basename(record.storedName))
  // 6.Kiểm tra file Excel có thực sự tồn tại trên máy chủ hay không.
  try {
    await fs.promises.access(filePath)
  } catch (err) {
    return reply.status(404).send('❌ File gốc không còn trên máy chủ (có thể đã bị xóa)')
  }
  // 7.Thiết lập phản hồi tải file
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .header('Content-Disposition', `attachment; filename="import_${record._id}.xlsx"; filename*=UTF-8''${encodeURIComponent(record.fileName || 'import.xlsx')}`)
    .send(fs.createReadStream(filePath))
})

// [Công dụng]API  Xóa sản phẩm (chỉ Admin).
// 1. Khai báo API
fastify.get('/products/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  //2. Xóa sản phẩm trong MongoDB
  await fastify.mongo.db.collection('products').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/products') //3.Chuyển hướng về danh sách sản phẩm
})

// ================= ĐƠN HÀNG BÁN (ORDERS) - trước là "deals" =================
// [Công dụng] hiển thị danh sách đơn hàng bán
fastify.get('/orders', { preHandler: staff }, async (req, reply) => {
  // 1.Lấy từ khóa tìm kiếm
  const searchKeyword = String(req.query.keyword || '').trim()
  const searchRegex = buildContainsRegex(searchKeyword)
  //2.Tạo điều kiện lọc
  const filter = { ...scopeFilter(req, 'assignedTo') }
  if (searchRegex) filter.orderCode = searchRegex
  //3.Truy vấn MongoDB
  const orders = await fastify.mongo.db.collection('orders').find(filter).sort({ createdAt: -1 }).toArray()
  //4.Lấy thông tin khách hàng
  const customers = await fastify.mongo.db.collection('customers').find().toArray()
  const customerNameById = new Map(customers.map(c => [c._id.toString(), c.name]))
  //5.Chuẩn bị dữ liệu hiển thị
  const ordersView = orders.map(o => ({
    ...o,
    customerName: o.customerId ? (customerNameById.get(o.customerId.toString()) || 'Chưa rõ') : 'Chưa rõ',
    itemSummary: (o.items || []).map(i => `${i.productName} x${i.quantity}`).join(', '),
    createdAtText: formatDate(o.createdAt)
  }))
  //6.Trả dữ liệu về giao diện
  return reply.view('orders.pug', { orders: ordersView, user: req.user, searchKeyword })
})
// [Công dụng] Chi tiết đơn: khách, sản phẩm, bảo hành, lịch sử hoạt động liên quan.
fastify.get('/orders/detail/:id', { preHandler: staff }, async (req, reply) => {
  const orderId = normalizeObjectId(req.params.id) //1.Lấy ID đơn hàng
  //2.Tìm đơn hàng trong mongo
  const order = orderId ? await fastify.mongo.db.collection('orders').findOne({ _id: orderId }) : null
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  //3.Kiểm tra quyền truy cập
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền xem đơn hàng này')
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
    createdAtText: formatDate(a.createdAt),
    createdByName: a.createdBy ? (staffNameById.get(a.createdBy.toString()) || 'Nhân viên') : 'Hệ thống'
  }))
  //Bổ sung trạng thái bảo hành thực tế bằng helper warrantyEffectiveStatus().
  const warrantiesView = warranties.map(w => ({ ...w, effectiveStatus: warrantyEffectiveStatus(w) }))
  // 11. Trả dữ liệu về giao diện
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

// [Công dụng] Hiển thị form tạo đơn 
fastify.get('/orders/add', { preHandler: staff }, async (req, reply) => {
  //1.Lấy khách hàng và sản phẩm cùng lúc:
  const [customers, products] = await Promise.all([
    fastify.mongo.db.collection('customers').find(scopeFilter(req, 'assignedTo')).sort({ name: 1 }).toArray(),
    fastify.mongo.db.collection('products').find().sort({ name: 1 }).toArray()
  ])
  //2.Hiển thị form tạo đơn
  return reply.view('order_add.pug', { customers, products, user: req.user, error: null, form: null })
})

// [Công dụng]Xử lý tạo đơn hàng, kiểm tra số lượng tồn kho, trừ kho và ghi nhận lịch sử.
fastify.post('/orders/add', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db // 1.Lấy dữ liệu từ form
  const { customerId, note } = req.body
  const productIds = toArrayField(req.body.productId)
  const quantities = toArrayField(req.body.quantity)

  // Tạo hàm renderError:Khi có lỗi, tải lại dữ liệu khách hàng và sản phẩm, sau đó hiển thị form cùng thông báo lỗi.
  const renderError = async message => {
    const [customers, products] = await Promise.all([
      db.collection('customers').find(scopeFilter(req, 'assignedTo')).sort({ name: 1 }).toArray(),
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
    const pid = normalizeObjectId(productIds[i])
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
    return renderError('Vui lòng chọn ít nhất một sản phẩm và số lượng hợp lệ.')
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
    return renderError(`Đơn hàng này hiện không có sẵn: ${problems.join('; ')}.`)
  }
  //4.Chuẩn bị dữ liệu sản phẩm trong đơn
  const items = [...merged.values()].map(({ product, quantity }) => ({
    productId: product._id,
    productName: product.name,
    quantity
  }))

  // 5.Trừ tồn kho nguyên tử
  const reservation = await reserveStock(items)
  if (!reservation.ok) {
    return renderError(`Đơn hàng này hiện không có sẵn: "${reservation.failedItem.productName}" vừa hết hàng hoặc không đủ số lượng.`)
  }
  //6.Tạo mã đơn hàng và xác định nhân viên phụ trách
  const orderCode = `DH-${Date.now().toString().slice(-6)}`
  const owner = await resolveOwner(db, customerId, req.user.id)
  //7.Lưu đơn hàng vào MongoDB,Dữ liệu đơn hàng được lưu trong collection orders.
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
    //8.Hoàn kho nếu tạo đơn thất bại
  } catch (err) {
    // Tạo đơn lỗi -> hoàn lại kho đã trừ để không bị hụt hàng oan
    await adjustStock(items, 1)
    throw err
  }
  //9 .Ghi lịch sử hoạt động,Ghi lại hoạt động tạo đơn hàng vào collection activities.
  await logActivity(db, {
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
async function buildOrderEditView(req, order, extra = {}) {
  const db = fastify.mongo.db
  const [customers, products] = await Promise.all([
    db.collection('customers').find({ $or: [scopeFilter(req, 'assignedTo'), { _id: order.customerId }] }).sort({ name: 1 }).toArray(),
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
fastify.get('/orders/edit/:id', { preHandler: staff }, async (req, reply) => {
  const orderId = normalizeObjectId(req.params.id)
  const order = orderId ? await fastify.mongo.db.collection('orders').findOne({ _id: orderId }) : null
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')
  return reply.view('order_edit.pug', await buildOrderEditView(req, order))
})

// [Công dụng] Lưu sửa đơn: khách hàng, ghi chú, sản phẩm (kể cả đơn đã xác nhận) và chỉnh tồn kho theo chênh lệch.
fastify.post('/orders/edit/:id', { preHandler: staff }, async (req, reply) => {
  const db = fastify.mongo.db
  const orderId = normalizeObjectId(req.params.id)
  const existing = orderId ? await db.collection('orders').findOne({ _id: orderId }) : null
  if (!existing) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
  if (!canActOnRecord(req, existing)) return reply.status(403).send('❌ Bạn không có quyền sửa đơn hàng này')

  const body = req.body || {}
  const note = String(body.note || '')
  const customerId = normalizeObjectId(body.customerId)
  const customer = customerId ? await db.collection('customers').findOne({ _id: customerId }) : null
  if (!customer) return reply.status(400).send('❌ Khách hàng không hợp lệ')

  // Người phụ trách không sửa tay: chỉ đổi theo khách khi đơn được chuyển sang khách khác
  let owner = existing.assignedTo
  if (String(customer._id) !== String(existing.customerId)) {
    if (!canAccessCustomer(req, customer)) return reply.status(403).send('❌ Khách hàng này do nhân viên khác phụ trách')
    owner = await resolveOwner(db, customer._id, existing.assignedTo || req.user.id)
  }

  let items = existing.items || []
  const increases = [] // cần trừ thêm kho
  const decreases = [] // cần hoàn lại kho
  const changes = []

  const productIds = toArrayField(body.productId)
  const quantities = toArrayField(body.quantity)
  const showError = async message => reply.view('order_edit.pug', await buildOrderEditView(req, { ...existing, customerId, note }, {
    error: message,
    rows: productIds.map((pid, i) => ({ productId: String(pid || ''), quantity: quantities[i] || 1 }))
  }))

  // Gộp các dòng trùng sản phẩm
  const wanted = new Map()
  for (let i = 0; i < productIds.length; i++) {
    const pid = normalizeObjectId(productIds[i])
    const qty = Math.floor(Number(quantities[i]) || 0)
    if (!pid || qty <= 0) continue
    wanted.set(String(pid), (wanted.get(String(pid)) || 0) + qty)
  }
  if (!wanted.size) return showError('Đơn hàng phải có ít nhất một sản phẩm với số lượng hợp lệ.')

  const old = new Map()
  for (const item of items.filter(i => i.productId)) {
    const key = String(item.productId)
    const prev = old.get(key)
    old.set(key, { ...item, quantity: Number(item.quantity || 0) + (prev ? prev.quantity : 0) })
  }

  // Sản phẩm đã có phiếu bảo hành thì không được bỏ khỏi đơn (tránh phiếu bảo hành sai máy)
  const warranties = await db.collection('warranties').find({ orderId: existing._id }).toArray()
  const locked = warranties.find(w => old.has(String(w.productId)) && !wanted.has(String(w.productId)))
  if (locked) return showError(`"${locked.productName}" đã có phiếu bảo hành ${locked.warrantyCode}. Hãy nhờ admin xóa phiếu này rồi sửa lại đơn.`)

  const newItems = []
  for (const [key, quantity] of wanted) {
    let base = old.get(key)
    if (!base) {
      const product = await db.collection('products').findOne({ _id: normalizeObjectId(key) })
      if (!product) return showError('Có sản phẩm không còn tồn tại trong kho.')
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
  const reservation = await reserveStock(increases)
  if (!reservation.ok) return showError(`"${reservation.failedItem.productName}" không đủ số lượng trong kho.`)

  items = [...items.filter(i => !i.productId), ...newItems]

  // Chỉ lưu nếu đơn chưa bị người khác sửa / xác nhận trong lúc này
  let result
  try {
    result = await db.collection('orders').updateOne(
      { _id: existing._id, status: existing.status, updatedAt: existing.updatedAt || null },
      { $set: { customerId, assignedTo: owner, items, note, updatedAt: new Date() } }
    )
  } catch (err) {
    await adjustStock(increases, 1)
    throw err
  }
  if (result.matchedCount === 0) {
    await adjustStock(increases, 1)
    return reply.status(409).send('❌ Đơn hàng vừa được người khác cập nhật. Vui lòng tải lại trang.')
  }
  await adjustStock(decreases, 1)

  // Cập nhật tên sản phẩm trong các lịch chăm sóc chưa làm của đơn này
  if (changes.length) {
    const summary = list => (list || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
    const pending = await db.collection('reminders').find({ orderId: existing._id, status: REMINDER_STATUSES[0] }).toArray()
    for (const r of pending) {
      const text = String(r.note || '').replace(`(${summary(existing.items)})`, () => `(${summary(items)})`)
      if (text !== r.note) await db.collection('reminders').updateOne({ _id: r._id }, { $set: { note: text } })
    }
  }

  if (changes.length) {
    await logActivity(db, {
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
fastify.get('/orders/confirm/:id', { preHandler: staff }, async (req, reply) => {
  //1. Tìm đơn hàng và kiểm tra quyền
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  if (!order) return reply.status(404).send('❌ Không tìm thấy đơn hàng')
    // kiểm tra quyền bằng hàm canActOnRecord
  if (!canActOnRecord(req, order)) return reply.status(403).send('❌ Bạn không có quyền thao tác trên đơn hàng này')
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
      const owner = await resolveOwner(db, order.customerId, req.user.id)
      //4.3 Tạo chuỗi tóm tắt sản phẩm,Chuỗi này đưa vào nội dung nhắc để nhân viên biết khách đã mua gì.
      const itemSummary = (order.items || []).map(i => `${i.productName} x${i.quantity}`).join(', ')
      //4.4 Duyệt qua danh sách lịch chăm sóc được cấu hình trong AFTER_SALES_FOLLOWUPS.
      for (const f of AFTER_SALES_FOLLOWUPS) {
        //4.5 tạo lịch nhắc tự động.
        const created = await createAutoReminder(db, {
          autoKey: `after-sales:${order._id}:${f.days}d`,
          customerId: order.customerId,
          dueDate: addDaysFromToday(f.days),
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
  await generateLifecycleReminders()
  //7. Ghi lịch sử xác nhận
  await logActivity(fastify.mongo.db, {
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
fastify.get('/orders/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => { //Kiểm tra quyền Admin
  //1. Tìm đơn hàng
  const order = await fastify.mongo.db.collection('orders').findOne({ _id: new ObjectId(req.params.id) })
  //2. Hoàn kho nếu đơn còn đang xử lý
  if (order && order.status === 'open') {
    await adjustStock(order.items, 1)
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
    await logActivity(fastify.mongo.db, {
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

  await generateWarrantyExpiryReminders({ force: true })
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

  await generateWarrantyExpiryReminders({ force: true })
  reply.redirect('/warranties')
})

// [Công dụng] Xóa phiếu bảo hành (chỉ Admin).
fastify.get('/warranties/delete/:id', { preHandler: [auth, isAdmin] }, async (req, reply) => {
  await fastify.mongo.db.collection('warranties').deleteOne({ _id: new ObjectId(req.params.id) })
  await generateWarrantyExpiryReminders({ force: true })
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
// [Công dụng] Giới hạn độ dài tiêu đề/nội dung/ghi chú xử lý khiếu nại.
const COMPLAINT_TITLE_MAX = 150
// [Công dụng] Giới hạn độ dài tiêu đề/nội dung/ghi chú xử lý khiếu nại.
const COMPLAINT_CONTENT_MAX = 2000
// [Công dụng] Giới hạn độ dài tiêu đề/nội dung/ghi chú xử lý khiếu nại.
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
