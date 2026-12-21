//========== Nhập sản phẩm từ Excel: form, file mẫu, xử lý nhập, lịch sử nhập.========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const path = require('node:path')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fastify = require('../app')
const { GIOI_HAN_LICH_SU, SO_LOI_NHAP_HIEN_THI, SO_LOI_NHAP_LUU_TOI_DA } = require('../cau_hinh/quy_dinh')
const { docFileExcelSanPham, taoFileMauSanPham } = require('../nghiep_vu/product_excel')
const { DANH_MUC_SAN_PHAM, HANG_SAN_PHAM, LOAI_SAN_PHAM } = require('../cau_hinh/constants')
const { laAdmin, xacThuc } = require('../trung_gian/auth')
const { taoMaSkuDuyNhat } = require('../nghiep_vu/inventory')
const { chuanHoaObjectId, dinhDangDungLuongFile, dinhDangNgayGio, thoatKyTuRegex } = require('../tien_ich/helpers')


// ----- NHẬP SẢN PHẨM TỪ FILE EXCEL (chỉ Admin) -----
// [Công dụng] Khai báo các biến cấu hình
const TUY_CHON_NHAP_SAN_PHAM = { brands: HANG_SAN_PHAM, categories: DANH_MUC_SAN_PHAM, types: LOAI_SAN_PHAM } //	Cung cấp danh sách hãng, danh mục, loại sản phẩm cho chức năng đọc Excel.

const THU_MUC_FILE_NHAP = path.join(__dirname, '..', 'import_files') // Xác định thư mục lưu file Excel gốc.

const CHE_DO_NHAP_CONG_DON = 'add'                   // Chế độ cộng dồn tồn kho.

const CHE_DO_NHAP_GHI_DE = 'overwrite'       // Chế độ ghi đè tồn kho.

const NHAN_CHE_DO_NHAP = { [CHE_DO_NHAP_CONG_DON]: 'Cộng dồn', [CHE_DO_NHAP_GHI_DE]: 'Ghi đè' } // nhãn hiển thị trên form


// [Công dụng] Hiển thị trang nhập sản phẩm từ Excel.
fastify.get('/products/import', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 1 . Trả về view products_import.pug với dữ liệu người dùng hiện tại, kết quả nhập, lỗi và chế độ nhập mặc định là cộng dồn.
  return reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: CHE_DO_NHAP_CONG_DON })
})


// [Công dụng] Tạo và tải file Excel mẫu để Admin nhập dữ liệu sản phẩm.
fastify.get('/products/import/template', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const buffer = await taoFileMauSanPham(TUY_CHON_NHAP_SAN_PHAM) // 1. Tạo file Excel
  return reply
    .header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') // 2. Thiết lập kiểu file
    .header('Content-Disposition', 'attachment; filename="mau_nhap_san_pham.xlsx"') // 3. Thiết lập tên file khi tải về
    .send(Buffer.from(buffer)) // 4. Gửi file Excel mẫu về trình duyệt để tải về
})

// [Công dụng] Xử lý file Excel: đọc, thêm mới hoặc cập nhật từng dòng, xử lý tồn kho theo chế độ, lưu file gốc và ghi lịch sử nhập kèm tồn kho trước/sau.
fastify.post('/products/import', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 1. Khởi tạo chế độ nhập mặc định là cộng dồn tồn kho
  let importMode = CHE_DO_NHAP_CONG_DON 
  // 2. Hàm hiển thị lại form nhập sản phẩm với dữ liệu bổ sung (kết quả, lỗi, chế độ nhập)
  const hienThi = extra => reply.view('products_import.pug', { user: req.user, result: null, error: null, mode: importMode, ...extra })
  // 3.Nhận và kiểm tra file Excel
  let file
  try {
    file = await req.file()
  } catch (err) {
    return hienThi({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  }
  if (!file) return hienThi({ error: 'Vui lòng chọn file Excel (.xlsx) để tải lên.' })
  // 4. Kiểm tra định dạng file: chỉ chấp nhận file Excel định dạng .xlsx
  if (!/\.xlsx$/i.test(file.filename || '')) return hienThi({ error: 'Chỉ hỗ trợ file Excel định dạng .xlsx (Lưu dạng: Excel Workbook).' })
  // 5. Chuyển file Excel thành buffer để xử lý
  let buffer
  try {
    buffer = await file.toBuffer()
  } catch (err) {
    return hienThi({ error: 'File quá lớn (tối đa 5MB).' })
  }

  //6. Xác định Admin muốn nhập theo chế độ nào.
  const modeField = file.fields && file.fields.mode
  if (modeField && modeField.value === CHE_DO_NHAP_GHI_DE) importMode = CHE_DO_NHAP_GHI_DE
  // 7. Đọc file Excel và chuyển thành dữ liệu sản phẩm.
  let parsed
  try {
    parsed = await docFileExcelSanPham(buffer, TUY_CHON_NHAP_SAN_PHAM)
  } catch (err) {
    fastify.log.error(err)
    return hienThi({ error: 'Không đọc được file. Hãy chắc chắn đây là file .xlsx hợp lệ (nên dùng file mẫu).' })
  }
  if (parsed.fatal) return hienThi({ error: parsed.fatal })

  // 8.Lưu file Excel gốc
  const storedName = `${crypto.randomUUID()}.xlsx`
  let fileSaved = false
  try {
    await fs.promises.mkdir(THU_MUC_FILE_NHAP, { recursive: true })
    await fs.promises.writeFile(path.join(THU_MUC_FILE_NHAP, storedName), buffer)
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
      const nameRegex = new RegExp(`^${thoatKyTuRegex(data.name)}$`, 'i')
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
          if (importMode === CHE_DO_NHAP_CONG_DON) {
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
        const sku = await taoMaSkuDuyNhat(col, skuSeed++)
        //12.1Tạo đối tượng sản phẩm
        const doc = {
          brand: 'Khác',
          category: 'Điện thoại',
          stockQty: 0,
          productType: LOAI_SAN_PHAM[0],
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
      errors: errors.slice(0, SO_LOI_NHAP_LUU_TOI_DA),
      changes,
      importedBy: chuanHoaObjectId(req.user.id),
      importedByName: req.user.name || req.user.username || '',
      createdAt: new Date()
    })
    historyId = inserted.insertedId.toString()
    //3. Nếu lưu lịch sử thất bại thì chỉ ghi log, không hủy kết quả nhập sản phẩm đã hoàn thành.
  } catch (err) {
    fastify.log.error(err)
  }
  //4. Hiển thị kết quả nhập Excel
  return hienThi({
    result: {
      fileName: file.filename,
      totalRows: parsed.totalRows,
      created,
      updated,
      skipped: errors.length,
      errors: errors.slice(0, SO_LOI_NHAP_HIEN_THI),
      moreErrors: Math.max(0, errors.length - SO_LOI_NHAP_HIEN_THI),
      modeText: NHAN_CHE_DO_NHAP[importMode],
      historyId
    }
  })
})

// [Công dụng] Danh sách lịch sử các lần nhập Excel (chỉ Admin).
fastify.get('/products/import/history', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 1. Truy cập collection lưu lịch sử nhập.
  const list = await fastify.mongo.db.collection('product_imports')
    .find({}, { projection: { changes: 0, errors: 0 } })
    .sort({ createdAt: -1 })
    .limit(GIOI_HAN_LICH_SU)
    .toArray()
  // 2. Chuyển đổi dữ liệu lịch sử trước khi gửi sang giao diện.
  const imports = list.map(i => ({
    ...i,
    id: i._id.toString(),
    createdAtText: dinhDangNgayGio(i.createdAt),
    modeText: NHAN_CHE_DO_NHAP[i.mode] || 'Ghi đè',
    sizeText: dinhDangDungLuongFile(i.fileSize),
    hasFile: !!i.storedName
  }))
  // 3. Truyền dữ liệu sang giao diện products_import_history.pug.
  return reply.view('products_import_history.pug', { user: req.user, imports, historyLimit: GIOI_HAN_LICH_SU })
})


// [Công dụng] Chi tiết một lần nhập: dòng đã xử lý, lỗi, tồn kho trước/sau.
fastify.get('/products/import/history/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const id = chuanHoaObjectId(req.params.id) // 1. Lấy ID lịch sử từ URL.
  // 2. Tìm bản ghi trong MongoDB.
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')
  // chuyển đổi và bổ sung dữ liệu lịch sử nhập Excel (record) thành một đối tượng mới có tên imp để truyền sang giao diện Pug hiển thị chi tiết lịch sử nhập kho.
  const imp = { // Khởi tạo đối tượng imp
    ...record, //Sao chép dữ liệu record
    id: record._id.toString(), //Chuyển ObjectId thành chuỗi
    createdAtText: dinhDangNgayGio(record.createdAt), //Định dạng ngày giờ
    modeText: NHAN_CHE_DO_NHAP[record.mode] || 'Ghi đè', //Chuyển mã chế độ nhập thành tên hiển thị
    sizeText: dinhDangDungLuongFile(record.fileSize), //Định dạng dung lượng file
    hasFile: !!record.storedName, //Kiểm tra file gốc có tồn tại trong bản ghi hay không
    errors: record.errors || [], //Đảm bảo errors luôn là mảng
    changes: record.changes || [], //Đảm bảo changes luôn là mảng
    moreErrors: Math.max(0, (record.skipped || 0) - (record.errors || []).length) //Tính số lỗi chưa được lưu chi tiết
  }
  //3. Hiển thị trang chi tiết lịch sử nhập.
  return reply.view('products_import_history_detail.pug', { user: req.user, imp })
})

// [Công dụng]Tải lại file Excel gốc
fastify.get('/products/import/history/:id/download', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const id = chuanHoaObjectId(req.params.id) //1.Chuyển ID nhận được từ URL thành ObjectId hợp lệ của MongoDB.
  //2.Tìm bản ghi lịch sử nhập Excel tương ứng trong MongoDB.
  const record = id ? await fastify.mongo.db.collection('product_imports').findOne({ _id: id }) : null
  //3.Kiểm tra có tìm thấy bản ghi lịch sử nhập Excel hay không.
  if (!record) return reply.status(404).send('❌ Không tìm thấy lịch sử nhập này')
  //4.Kiểm tra bản ghi lịch sử nhập có lưu tên file Excel gốc hay không.
  if (!record.storedName) return reply.status(404).send('❌ Lần nhập này không có file đính kèm')
  // 5.Tạo đường dẫn đầy đủ đến file Excel cần tải xuống.
  const filePath = path.join(THU_MUC_FILE_NHAP, path.basename(record.storedName))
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
