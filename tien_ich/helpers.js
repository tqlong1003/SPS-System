// ========Hàm phụ trợ thuần (xử lý chuỗi, ngày tháng, ObjectId, định dạng...). Không truy cập DB.===========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const { LOAI_SAN_PHAM } = require('../cau_hinh/constants')



// Thoát các ký tự đặc biệt của regex để tìm kiếm theo từ khóa người dùng gõ không bị lỗi/injection.
function thoatKyTuRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}


// Tạo regex 'chứa từ khóa' (không phân biệt hoa/thường) dùng cho ô tìm kiếm; từ khóa rỗng trả null.
function taoRegexChuaTuKhoa(keyword) {
  const trimmed = String(keyword || '').trim()
  if (!trimmed) return null
  return new RegExp(thoatKyTuRegex(trimmed), 'i')
}



// Chuyển chuỗi/đối tượng bất kỳ thành ObjectId hợp lệ của MongoDB, không hợp lệ trả null.
function chuanHoaObjectId(value) {
  if (!value) return null
  if (value instanceof ObjectId) return value
  const str = typeof value === 'object' && value.value ? value.value : value
  return ObjectId.isValid(str) ? new ObjectId(str) : null
}



// Luôn trả về mảng, kể cả khi form chỉ gửi 1 giá trị (ví dụ nhiều dòng sản phẩm trong đơn hàng).
function chuyenThanhMang(value) {
  if (value === undefined || value === null || value === '') return []
  return Array.isArray(value) ? value : [value]
}


//  Định dạng ngày hiển thị kiểu Việt Nam (dd/mm/yyyy); rỗng thì hiện 'Chưa cập nhật'.
function dinhDangNgay(value) {
  if (!value) return 'Chưa cập nhật'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return String(value)
  return d.toLocaleDateString('vi-VN')
}


// Đổi ngày sang yyyy-mm-dd để gán cho thuộc tính value của <input type='date'>.
function chuyenGiaTriNhapNgay(value) {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toISOString().slice(0, 10)
}


// Tính số ngày từ hôm nay đến một ngày cho trước dùng cho bảo hành, nhắc lịch quá hạn.
function soNgayConLai(dateValue) {
  if (!dateValue) return null
  const target = new Date(dateValue)
  if (Number.isNaN(target.getTime())) return null
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const diffMs = target.getTime() - startOfToday.getTime()
  return Math.round(diffMs / (1000 * 60 * 60 * 24))
}


// Tính trạng thái bảo hành THỰC TẾ từ ngày hết hạn (Còn bảo hành / Hết hạn / Đã bảo hành xong), không tin trường status nhập tay.
function trangThaiBaoHanhThucTe(w) {
  if (w.status === 'Đã bảo hành xong') return 'Đã bảo hành xong'
  const days = soNgayConLai(w.expiryDate)
  if (days !== null && days < 0) return 'Hết hạn'
  return 'Còn bảo hành'
}


//  Tính thâm niên (ví dụ '2 năm 3 tháng') từ ngày vào làm của nhân viên.
function dinhDangThamNien(dateValue) {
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
function laSinhNhatThangNay(birthDate) {
  if (!birthDate) return false
  const parts = String(birthDate).split('-')
  const month = parts.length === 3 ? Number(parts[1]) : Number(parts[0])
  if (!month) return false
  return month === (new Date().getMonth() + 1)
}


// Cộng thêm N tháng vào một ngày (yyyy-mm-dd) - dùng để tính ngày hết hạn bảo hành.
function congThang(dateStr, months) {
  const d = dateStr ? new Date(`${dateStr}T00:00:00`) : new Date()
  if (Number.isNaN(d.getTime())) return ''
  return congThangCucBo(d, Number(months || 0))
}


//  Định dạng yyyy-mm-dd theo GIỜ ĐỊA PHƯƠNG (toISOString dùng UTC nên ở VN trước 7h sáng sẽ lệch 1 ngày).
function chuyenChuoiNgayCucBo(d) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}


// [Công dụng] Trả về ngày (yyyy-mm-dd) sau hôm nay N ngày - dùng để đặt ngày hẹn cho lịch nhắc.
function congNgayTuHomNay(days) {
  const d = new Date()
  d.setDate(d.getDate() + Number(days || 0))
  return chuyenChuoiNgayCucBo(d)
}


// Kiểm tra ngày sinh hợp lệ: đúng định dạng, là ngày có thật, không ở tương lai, từ năm 1900.
function ngaySinhHopLe(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  if (!m) return false
  const y = Number(m[1]); const mo = Number(m[2]); const d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return false
  return y >= 1900 && dt.getTime() <= Date.now()
}


//  Đổi vd:'2000-05-17' thành '17/05/2000' để hiển thị (không qua Date để khỏi lệch múi giờ).
function dinhDangNgaySinh(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}


//  Tính tuổi chính xác từ ngày sinh yyyy-mm-dd.
function tinhTuoiTuNgaySinh(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''))
  if (!m) return null
  const now = new Date()
  let age = now.getFullYear() - Number(m[1])
  if (now.getMonth() + 1 < Number(m[2]) || (now.getMonth() + 1 === Number(m[2]) && now.getDate() < Number(m[3]))) age--
  return age
}


//Lấy giá trị thực của 1 field, kể cả khi request là multipart (field đến dạng { value, ... }).
function layGiaTriTruong(field) {
  if (field === undefined || field === null) return ''
  return typeof field === 'object' && 'value' in field ? field.value : field
}


// Đọc & chuẩn hóa thông tin sản phẩm từ form (dùng chung cho thêm / sửa).
// Chỉ gồm: mã SP, tên SP, hãng, danh mục, tồn kho + chi tiết (loại hàng, bảo hành, màu).
function phanTichTruongSanPham(body) {
  const vanBan = key => String(layGiaTriTruong(body[key])).trim()
  const warrantyRaw = vanBan('warrantyMonths')

  return {
    sku: vanBan('sku'),
    name: vanBan('name'),
    brand: vanBan('brand') || 'Khác',
    category: vanBan('category') || 'Điện thoại',
    stockQty: Number(vanBan('stockQty')) || 0,
    // --- Chi tiết sản phẩm ---
    productType: vanBan('productType') || LOAI_SAN_PHAM[0],
    warrantyMonths: warrantyRaw === '' ? 12 : (Number(warrantyRaw) || 0),
    color: vanBan('color')
  }
}


// ---------- LỊCH NHẮC THEO GIAI ĐOẠN: ĐANG DÙNG / TÁI MUA / NGUY CƠ RỜI BỎ (TỰ ĐỘNG) ----------
//Cộng N tháng vào ngày theo giờ địa phương, ngày 31 + 1 tháng rơi vào cuối tháng chứ không tràn sang tháng sau.
function congThangCucBo(date, months) {
  const d = new Date(date)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + months)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  return chuyenChuoiNgayCucBo(d)
}


// [Công dụng] Chuyển dung lượng file từ Byte sang KB hoặc MB để dễ hiển thị.
function dinhDangDungLuongFile(bytes) {
  const n = Number(bytes || 0)
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(n / 1024))} KB`
}


// [Công dụng] Định dạng ngày giờ kiểu Việt Nam, giá trị lỗi trả chuỗi rỗng.
function dinhDangNgayGio(value) {
  if (!value) return ''
  const d = new Date(value)
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('vi-VN')
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  chuanHoaObjectId,
  chuyenChuoiNgayCucBo,
  chuyenGiaTriNhapNgay,
  chuyenThanhMang,
  congNgayTuHomNay,
  congThang,
  congThangCucBo,
  dinhDangDungLuongFile,
  dinhDangNgay,
  dinhDangNgayGio,
  dinhDangNgaySinh,
  dinhDangThamNien,
  laSinhNhatThangNay,
  layGiaTriTruong,
  ngaySinhHopLe,
  phanTichTruongSanPham,
  soNgayConLai,
  taoRegexChuaTuKhoa,
  thoatKyTuRegex,
  tinhTuoiTuNgaySinh,
  trangThaiBaoHanhThucTe
}
