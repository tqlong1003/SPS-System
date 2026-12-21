//======== Cấp tài khoản, danh sách / sửa / xóa tài khoản.============

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const bcrypt = require('bcrypt')
const fastify = require('../app')
const { TAT_CA_VAI_TRO, VAI_TRO_NOI_BO } = require('../cau_hinh/constants')
const { DO_DAI_MAT_KHAU_TOI_THIEU, DO_DAI_TEN_DANG_NHAP_TOI_THIEU, MAU_EMAIL, MAU_KY_TU_BO_KHI_KIEM_TRA_SDT, MAU_SO_DIEN_THOAI } = require('../cau_hinh/quy_dinh')
const { xacThuc, yeuCauNhanVien } = require('../trung_gian/auth')
const { boLocPhamVi, coQuyenThaoTacBanGhi, xacDinhNguoiPhuTrach, xacDinhNhanVienPhu } = require('../nghiep_vu/access')
const { taoNhanVienChoTaiKhoan } = require('../nghiep_vu/accounts')
const { NHAN_VIEN_DANG_LAM, NHAN_VIEN_TAM_VANG, TEN_KHO_CHO_PHAN_CONG, banGiaoKhiXoaTaiKhoan, nhanVienDangLamViec } = require('../nghiep_vu/handover')
const { dongBoNhacSinhNhatKhachHang, taoNhacLichTuDong } = require('../nghiep_vu/reminders')
const { chuanHoaObjectId, chuyenChuoiNgayCucBo, dinhDangNgay, ngaySinhHopLe } = require('../tien_ich/helpers')


//  hàm hỗ trợ taiDuLieuDangKy(req) kết nối mongo Lấy danh sách nhân viên và khách hàng chưa có tài khoản để hiển thị ở form cấp tài khoản.
async function taiDuLieuDangKy(req) {
  const db = fastify.mongo.db // 1. kết nối cơ sở dữ liệu MongoDB.
  const linkableFilter = { userId: null, ...boLocPhamVi(req, 'assignedTo') } // 2. Tạo điều kiện lọc khách hàng
  // 3. Lấy danh sách nhân viên và khách hàng chưa có tài khoản
  const [staffList, linkableCustomers] = await Promise.all([
    db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).sort({ name: 1 }).toArray(),  //Lấy danh sách nhân viên
    db.collection('customers').find(linkableFilter).sort({ name: 1 }).toArray() //Lấy danh sách khách hàng chưa có tài khoản (nhân viên chỉ thấy khách mình phụ trách)
  ])
  return { staffList, linkableCustomers } //Trả về hai danh sách để giao diện Pug sử dụng.
}


// công dụng :Hiển thị trang cấp tài khoản cho Admin và nhân viên.
fastify.get('/register', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  // 1. Lấy customerId từ URL kiểm tra xem khách hàng đó có tồn tại và chưa có tài khoản
  const prefillCustomerId = chuanHoaObjectId(req.query.customerId)
  // 2.Hiển thị giao diện Pug
  return reply.view('register.pug', {
    user: req.user,
    error: null,
    form: {},
    prefillCustomerId: prefillCustomerId ? String(prefillCustomerId) : '',
    ...(await taiDuLieuDangKy(req))
  })
})

// Xử lý cấp tài khoản
fastify.post('/register', { preHandler: yeuCauNhanVien }, async (req, reply) => {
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
  const baoLoi = async message => reply.view('register.pug', {
    user: req.user,
    error: message,
    form: body,
    prefillCustomerId: '',
    ...(await taiDuLieuDangKy(req))
  })

  // 5. Kiểm tra dữ liệu nhập từ form .Kiểm tra vai trò tài khoản
  if (role !== 'user' && role !== 'customer') {
    return reply.status(400).send('❌ Vai trò tài khoản không hợp lệ')
  }
  // 6. Kiểm tra dữ liệu đầu vào nhập từ form
  if (username.length < DO_DAI_TEN_DANG_NHAP_TOI_THIEU) return baoLoi(`Tên đăng nhập phải có ít nhất ${DO_DAI_TEN_DANG_NHAP_TOI_THIEU} ký tự!`)
  if (!phone) return baoLoi('Vui lòng nhập số điện thoại!')
  if (!MAU_SO_DIEN_THOAI.test(phone.replace(MAU_KY_TU_BO_KHI_KIEM_TRA_SDT, ''))) return baoLoi('Số điện thoại không hợp lệ (chỉ gồm 9-12 chữ số)!')
  if (password.length < DO_DAI_MAT_KHAU_TOI_THIEU) return baoLoi(`Mật khẩu phải có ít nhất ${DO_DAI_MAT_KHAU_TOI_THIEU} ký tự!`)
  if (role === 'user') {
    if (!staffEmail) return baoLoi('Vui lòng nhập email nhân viên!')
    if (!MAU_EMAIL.test(staffEmail)) return baoLoi('Email không hợp lệ!')
    if (!staffBirthDate) return baoLoi('Vui lòng nhập ngày sinh nhân viên!')
    if (!ngaySinhHopLe(staffBirthDate)) return baoLoi('Ngày sinh không hợp lệ (không được ở tương lai)!')
    if (!staffAddress) return baoLoi('Vui lòng nhập nơi ở của nhân viên!')
  }
  // 7. Kiểm tra tên đăng nhập đã tồn tại chưa
  const existingUser = await db.collection('users').findOne({ username })
  if (existingUser) return baoLoi('Tên đăng nhập đã tồn tại!')

  // 8. Xác định hồ sơ khách hàng cần liên kết
  let linkedCustomer = null //Khởi tạo biến lưu hồ sơ khách hàng cần liên kết.
  if (role === 'customer') {  //Nếu đang cấp tài khoản cho  khách hàng thì thực hiện xử lý sau đây:
    //Trường hợp 1: Chọn khách hàng có sẵn
    const linkId = chuanHoaObjectId(body.customerId)  //Lấy ID khách hàng từ form và chuẩn hóa thành ObjectId.
    if (linkId) {
      linkedCustomer = await db.collection('customers').findOne({ _id: linkId }) //Tìm hồ sơ khách hàng trong cơ sở dữ liệu MongoDB theo ID.
      if (!linkedCustomer) return baoLoi('Không tìm thấy hồ sơ khách hàng đã chọn!')  //Kiểm tra hồ sơ có tồn tại không:
      if (linkedCustomer.userId) return baoLoi('Khách hàng này đã có tài khoản đăng nhập!') //Kiểm tra khách hàng đã có tài khoản chưa:
      // Kiểm tra quyền nhân viên:
      if (!isAdminUser && !coQuyenThaoTacBanGhi(req, linkedCustomer)) {
        return reply.status(403).send('❌ Bạn chỉ được cấp tài khoản cho khách hàng do bạn phụ trách')
      }
      //Trường hợp 2: Tạo khách hàng mới,nếu không chọn khách hàng có sẵn thì phải nhập họ tên để tạo hồ sơ khách hàng mới.
    } else if (!name) {
      return baoLoi('Vui lòng nhập họ tên khách hàng!')
    }
  } else if (!name) {
    return baoLoi('Vui lòng nhập họ tên nhân viên!')  //Đối với trường hợp cấp tài khoản nhân viên:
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
    createdBy: chuanHoaObjectId(req.user.id),
    createdAt: new Date()
  }
  //tạo tài khoản trong mongo "users".
  const { insertedId: accountId } = await db.collection('users').insertOne(userDoc)
  //.11: Xử lý theo từng loại tài khoản
  if (role === 'user') {
    //11.1: Cấp tài khoản Nhân viên -> tự động khởi tạo hồ sơ nhân viên tương ứng
    await taoNhanVienChoTaiKhoan(accountId, { name: displayName, phone: displayPhone, email: staffEmail, birthDate: staffBirthDate, address: staffAddress })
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
        assignedTo: isAdminUser ? chuanHoaObjectId(body.assignedTo) : chuanHoaObjectId(req.user.id),
        note: 'Hồ sơ được tạo tự động khi cấp tài khoản đăng nhập cho khách hàng.',
        userId: accountId,
        createdAt: new Date()
      })
      customerDocId = created.insertedId
    }

    //11.3:Liên kết ngược từ tài khoản sang khách hàng
    await db.collection('users').updateOne({ _id: accountId }, { $set: { customerId: customerDocId } })
    await dongBoNhacSinhNhatKhachHang(customerDocId) //11.4:Đồng bộ nhắc sinh nhật khách hàng
    // 11.5:Tự tạo lịch nhắc: gửi thông báo thông tin tài khoản cho khách sau khi cấp tài khoản.
    try {
      //1: Xác định nhân viên phụ trách khách hàng
      const owner = await xacDinhNguoiPhuTrach(db, customerDocId, req.user.id)
      //2: Tạo lịch nhắc tự động
      await taoNhacLichTuDong(db, {
        autoKey: `account-created:${accountId}`, //Khóa chống trùng
        customerId: customerDocId, //ID khách hàng
        dueDate: chuyenChuoiNgayCucBo(new Date()), //Ngày hẹn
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


// công dụng: Hiển thị danh sách tài khoản (admin xem tất cả, nhân viên chỉ xem của mình).
fastify.get('/accounts', { preHandler: [xacThuc] }, async (req, reply) => {
  // 1. Kiểm tra quyền Admin
  if (req.user.role !== 'admin') {
    return reply.status(403).send(
      '❌ Bạn không có quyền xem danh sách tài khoản'
    )
  }

  // 2.Xác định tab vai trò cần hiển thị Nếu không hợp lệ hoặc không có thì mặc định là admin.
  const roleFilter = TAT_CA_VAI_TRO.includes(req.query.role) ? req.query.role : 'admin'
  // 3. Lấy danh sách tài khoản từ MongoDB theo vai trò đã xác định, sắp xếp theo tên.
  const accounts = await fastify.mongo.db
    .collection('users')
    .find({ role: roleFilter })
    .sort({ name: 1 })
    .toArray()
  // 4. Lấy danh sách tất cả nhân viên để hiển thị tên nhân viên phụ trách, trạng thái tạm vắng, cảnh báo thiếu nhân viên phụ.
  const allStaff = await fastify.mongo.db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO } }).toArray()
  const nameById = new Map(allStaff.map(a => [a._id.toString(), a.name || a.username])) // Tạo Map lưu tên nhân viên theo ID
  const backupById = new Map(allStaff.map(a => [a._id.toString(), a.backupStaffId ? a.backupStaffId.toString() : ''])) //Tạo Map lưu nhân viên phụ
  const awayIds = new Set(allStaff.filter(a => !nhanVienDangLamViec(a)).map(a => a._id.toString())) //Tạo danh sách nhân viên đang vắng
  // 4. Tạo Map để lưu tên nhân viên đang phụ trách tương ứng với tài khoản khách hàng(Chỉ thực hiện khi đang xem tab khách hàng).
  const ownerByAccountId = new Map()
  if (roleFilter === 'customer' && accounts.length) {
    const linked = await fastify.mongo.db.collection('customers')
      .find({ userId: { $in: accounts.map(a => a._id) } }, { projection: { userId: 1, assignedTo: 1, pendingReassign: 1 } }).toArray()
    for (const c of linked) {  // Duyệt qua từng hồ sơ khách hàng liên kết với tài khoản
      const ownerName = c.assignedTo ? (nameById.get(c.assignedTo.toString()) || 'Chưa rõ') : (c.pendingReassign ? TEN_KHO_CHO_PHAN_CONG : 'Chưa phân công')
      ownerByAccountId.set(c.userId.toString(), ownerName)
    }
  }
  //5.Xử lý dữ liệu trước khi hiển thị
  const accountsView = accounts.map(a => ({
    ...a,
    assignedStaffName: roleFilter === 'customer' ? (ownerByAccountId.get(a._id.toString()) || 'Chưa có hồ sơ khách') : '',
    // Nếu là nhân viên thì hiển thị tên nhân viên phụ, nếu không có hoặc không phải nhân viên thì hiển thị rỗng.
    backupStaffName: VAI_TRO_NOI_BO.includes(a.role) && a.backupStaffId ? (nameById.get(a.backupStaffId.toString()) || 'Chưa rõ') : '',
    //Kiểm tra hai nhân viên phụ của nhau
    mutualBackup: VAI_TRO_NOI_BO.includes(a.role) && !!a.backupStaffId && backupById.get(a.backupStaffId.toString()) === a._id.toString(),
    //Kiểm tra tình trạng nhân viên
    availability: VAI_TRO_NOI_BO.includes(a.role) ? (awayIds.has(a._id.toString()) ? NHAN_VIEN_TAM_VANG : NHAN_VIEN_DANG_LAM) : '',
    //Nếu có ngày kết thúc nghỉ (leaveTo) thì định dạng ngày để hiển thị.
    leaveToText: a.leaveTo ? dinhDangNgay(a.leaveTo) : '',
    //Kiểm tra nhân viên phụ có đang tạm vắng hay không
    backupAway: VAI_TRO_NOI_BO.includes(a.role) && !!a.backupStaffId && awayIds.has(a.backupStaffId.toString()),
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


//  công dụng:Hiển thị trang chỉnh sửa tài khoản.
fastify.get('/accounts/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  //1. Lấy ID tài khoản từ URL và chuẩn hóa thành ObjectId
  const accountId = chuanHoaObjectId(req.params.id)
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
  return reply.view('account_edit.pug', await taoDuLieuSuaTaiKhoan(req, account, {}))
})


//hàm phụ trợ để chuẩn bị dữ liệu để hiển thị giao diện chỉnh sửa tài khoản.
async function taoDuLieuSuaTaiKhoan(req, account, extra) {
  const db = fastify.mongo.db
  const canSetBackup = req.user.role === 'admin' && VAI_TRO_NOI_BO.includes(account.role) // Kiểm tra có được phép thiết lập nhân viên phụ không (chỉ admin mới được đặt nhân viên phụ cho nv)
  // Lấy danh sách nhân viên để hiển thị trong dropdown chọn nhân viên phụ (chỉ admin mới thấy)
  const staffList = canSetBackup
    ? await db.collection('users').find({ role: { $in: VAI_TRO_NOI_BO }, _id: { $ne: account._id } }).sort({ name: 1 }).toArray()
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
fastify.post('/accounts/edit/:id', { preHandler: yeuCauNhanVien }, async (req, reply) => {
  const { name, phone } = req.body //Lấy dữ liệu từ form
  //1. Lấy tài khoản cần sửa
  const accountId = chuanHoaObjectId(req.params.id)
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
    const baoLoi = async message => reply.view('account_edit.pug', await taoDuLieuSuaTaiKhoan(req, account, {
      error: message,
      account: { ...account, name: name || account.name, phone: phone || '', username: newUsername || account.username }
    }))

    if (newUsername && newUsername !== account.username) {
      if (newUsername.length < DO_DAI_TEN_DANG_NHAP_TOI_THIEU) return baoLoi(`Tên đăng nhập phải có ít nhất ${DO_DAI_TEN_DANG_NHAP_TOI_THIEU} ký tự!`)
      if (/\s/.test(newUsername)) return baoLoi('Tên đăng nhập không được chứa khoảng trắng!')
      const taken = await fastify.mongo.db.collection('users').findOne({ username: newUsername, _id: { $ne: account._id } })
      if (taken) return baoLoi('Tên đăng nhập này đã tồn tại, vui lòng chọn tên khác!')
      updateData.username = newUsername
    }
    if (newPassword || confirmPassword) {
      if (newPassword.length < DO_DAI_MAT_KHAU_TOI_THIEU) return baoLoi(`Mật khẩu mới phải có ít nhất ${DO_DAI_MAT_KHAU_TOI_THIEU} ký tự!`)
      if (newPassword !== confirmPassword) return baoLoi('Mật khẩu xác nhận không khớp!')
      updateData.password = await bcrypt.hash(newPassword, 10)
    }
  }

  //5. Admin thiết lập nhân viên phụ
  if (req.user.role === 'admin' && VAI_TRO_NOI_BO.includes(account.role)) {
    const backupId = await xacDinhNhanVienPhu(fastify.mongo.db, req.body.backupStaffId, account._id)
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


// chức năng xóa tài khoản đăng nhập (chỉ Admin): bàn giao khách của nhân viên bị xóa cho người phụ, giữ lại hồ sơ khách nếu xóa tài khoản khách.
fastify.get('/accounts/delete/:id', { preHandler: [xacThuc] }, async (req, reply) => {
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
  const accountId = chuanHoaObjectId(req.params.id)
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
  if (removedAccount && VAI_TRO_NOI_BO.includes(removedAccount.role)) {
    await banGiaoKhiXoaTaiKhoan(fastify.mongo.db, removedAccount, req.user)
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
