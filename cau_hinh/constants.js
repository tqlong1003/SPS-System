//====Hằng số nghiệp vụ dùng chung (danh sách chọn, lịch chăm sóc, vai trò...).======

const HANG_SAN_PHAM = ['Apple', 'Samsung', 'Xiaomi', 'Oppo', 'Vivo', 'Realme', 'Nokia', 'Khác']

const DANH_MUC_SAN_PHAM = ['Điện thoại', 'Máy tính bảng', 'Đồng hồ thông minh', 'Phụ kiện']

const LOAI_SAN_PHAM = ['Mới 100% (chính hãng)', 'Like new', 'Cũ đã qua sử dụng', 'Hàng trưng bày']

const LOAI_HOAT_DONG = ['Gọi điện tư vấn', 'Nhắn tin/Zalo', 'Gặp trực tiếp', 'Hỗ trợ bảo hành', 'Khác']


//Hai trạng thái của một lịch nhắc chăm sóc khách: 'Chờ thực hiện' và 'Đã hoàn thành'.
const TRANG_THAI_NHAC_LICH = ['Chờ thực hiện', 'Đã hoàn thành']



// Cấu hình lịch chăm sóc sau bán hàng tự động (7 ngày, 1 tháng) tính từ ngày xác nhận đơn 
const LICH_CHAM_SOC_SAU_BAN = [
  { days: 7, label: '7 ngày', prompt: 'hỏi khách dùng máy có ổn không, cần hỗ trợ cài đặt gì không' },
  { days: 30, label: '1 tháng', prompt: 'hỏi mức độ hài lòng, nhắc phụ kiện / quyền lợi bảo hành' }
]


// Cấu hình quét bảo hành sắp hết hạn: nhắc khi còn <= 30 ngày, quét lại mỗi 6 giờ.
const SO_NGAY_NHAC_BAO_HANH_SAP_HET = 30

// Chu kỳ quét bảo hành sắp hết hạn (ngoài lần quét khi khởi động server)
const CHU_KY_QUET_NHAC_TU_DONG_MS = 6 * 60 * 60 * 1000


// Cấu hình lịch chăm sóc theo giai đoạn vòng đời( tự động): Đang dùng (3/6/12 tháng)
const LICH_CHAM_SOC_DANG_DUNG = [
  { months: 3, label: '3 tháng' },
  { months: 6, label: '6 tháng' },
  { months: 12, label: '1 năm' }
]

// Gợi ý nội dung nhắc nhở cho nhân viên khi tạo lịch chăm sóc theo giai đoạn vòng đời
const GOI_Y_DANG_DUNG = 'hỏi thăm tình trạng sử dụng, gợi ý phụ kiện phù hợp, nhắc vệ sinh / kiểm tra máy định kỳ' //cho giai đoạn đang dùng 3,6,12 tháng sau khi mua

const SO_THANG_TAI_MUA = 18 //Cấu hình theo giai đoạn tái mua

const GOI_Y_TAI_MUA = 'gợi ý đổi máy mới, giới thiệu chương trình thu cũ đổi mới'

const SO_NGAY_NGUY_CO_ROI_BO = 90 // cấu hình theo giai đoạn nguy cơ rời bỏ.

const GOI_Y_NGUY_CO_ROI_BO = 'gọi hỏi thăm khách, gửi ưu đãi để khuyến khích quay lại mua'

// Lịch theo mốc tháng được tạo NGAY (hiện đủ các mốc tương lai trong danh sách). Với đơn cũ đã qua mốc:vẫn bù nếu mốc mới qua trong N ngày gần đây, quá lâu thì bỏ (tránh tạo hàng loạt lịch quá hạn của đơn cũ)
const SO_NGAY_BU_LICH_VONG_DOI = 14


//  Nhãn + màu hiển thị từng giai đoạn chăm sóc ở trang Nhắc lịch (theo trường source của reminder).
const NHAN_GIAI_DOAN_NHAC = {
  'after-sales': { label: 'Mới mua', bg: '#e8f0fe', color: '#1a73e8' },
  'using': { label: 'Đang dùng', bg: '#e6f4ea', color: '#137333' },
  'warranty-expiry': { label: 'Bảo hành', bg: '#fef7e0', color: '#b06000' },
  'churn-risk': { label: 'Nguy cơ rời bỏ', bg: '#fce8e6', color: '#c5221f' },
  'rebuy': { label: 'Tái mua', bg: '#f3e8fd', color: '#7b1fa2' }
}


// Hằng số của hồ sơ nhân sự: chỉ có 1 chức vụ duy nhất 'Nhân viên' và danh sách giới tính.
const CHUC_VU_NHAN_VIEN = 'Nhân viên'

const DANH_SACH_GIOI_TINH = ['Nam', 'Nữ', 'Khác']


// Vai trò tài khoản: VAI_TRO_NOI_BO = nội bộ cửa hàng (admin, user); TAT_CA_VAI_TRO = thêm khách hàng.
const VAI_TRO_NOI_BO = ['admin', 'user']            // nội bộ cửa hàng

const TAT_CA_VAI_TRO = ['admin', 'user', 'customer']  // thêm khách hàng

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().
module.exports = {
  CHU_KY_QUET_NHAC_TU_DONG_MS,
  CHUC_VU_NHAN_VIEN,
  DANH_MUC_SAN_PHAM,
  DANH_SACH_GIOI_TINH,
  GOI_Y_DANG_DUNG,
  GOI_Y_NGUY_CO_ROI_BO,
  GOI_Y_TAI_MUA,
  HANG_SAN_PHAM,
  LICH_CHAM_SOC_DANG_DUNG,
  LICH_CHAM_SOC_SAU_BAN,
  LOAI_HOAT_DONG,
  LOAI_SAN_PHAM,
  NHAN_GIAI_DOAN_NHAC,
  SO_NGAY_BU_LICH_VONG_DOI,
  SO_NGAY_NGUY_CO_ROI_BO,
  SO_NGAY_NHAC_BAO_HANH_SAP_HET,
  SO_THANG_TAI_MUA,
  TAT_CA_VAI_TRO,
  TRANG_THAI_NHAC_LICH,
  VAI_TRO_NOI_BO
}
