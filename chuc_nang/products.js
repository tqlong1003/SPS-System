// =======Sản phẩm / kho điện thoại: danh sách, chi tiết, thêm/sửa/xóa.========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const { ObjectId } = require('mongodb')
const fastify = require('../app')
const { DANH_MUC_SAN_PHAM, HANG_SAN_PHAM, LOAI_SAN_PHAM } = require('../cau_hinh/constants')
const { NGUONG_SAP_HET_HANG } = require('../cau_hinh/quy_dinh')
const { laAdmin, xacThuc } = require('../trung_gian/auth')
const { chuanHoaObjectId, phanTichTruongSanPham, taoRegexChuaTuKhoa } = require('../tien_ich/helpers')


// [Công dụng] Hiển thị danh sách sản phẩm
fastify.get('/products', { preHandler: [xacThuc] }, async (req, reply) => { // 1.Kiểm tra đăng nhập
  const searchKeyword = String(req.query.keyword || '').trim() //2. lấy từ khóa tìm kiếm
  const searchRegex = taoRegexChuaTuKhoa(searchKeyword) //3. Tạo biểu thức tìm kiếm
  // 4. Tạo điều kiện tìm kiếm
  const filter = {}
  if (searchRegex) {
    filter.$or = [{ name: searchRegex }, { sku: searchRegex }, { brand: searchRegex }, { category: searchRegex }]
  }
  // 5.Lọc sản phẩm sắp hết hàng
  const showLowStockOnly = req.query.filter === 'lowstock' && req.user.role !== 'customer'
  if (showLowStockOnly) filter.stockQty = { $lte: NGUONG_SAP_HET_HANG }
  //6.Truy vấn MongoDB
  const products = await fastify.mongo.db.collection('products').find(filter).sort({ createdAt: -1 }).toArray()
  //7.Hiển thị giao diện
  return reply.view('products.pug', { products, user: req.user, searchKeyword, showLowStockOnly })
})


// [Công dụng] Chi tiết sản phẩm: tên, mã, bảo hành, loại, hãng, màu.
fastify.get('/products/detail/:id', { preHandler: [xacThuc] }, async (req, reply) => { // 1. Lấy ID sản phẩm từ URL
  const productId = chuanHoaObjectId(req.params.id) //2. kiểm tra và chuyển ID hợp lệ thành MongoDB ObjectId.
  // 3. Truy vấn sản phẩm theo ID trong cơ sở dữ liệu MongoDB
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  return reply.view('product_detail.pug', { product, user: req.user }) // 4.Hiển thị chi tiết sản phẩm
})


// [Công dụng] Hiển thị form thêm sản phẩm (chỉ Admin).
fastify.get('/products/add', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  // 1. Trả về view product_add.pug với dữ liệu người dùng hiện tại và danh sách hãng, loại, kiểu sản phẩm
  return reply.view('product_add.pug', { user: req.user, brands: HANG_SAN_PHAM, categories: DANH_MUC_SAN_PHAM, productTypes: LOAI_SAN_PHAM })
})


// [Công dụng] Lưu sản phẩm mới, tự sinh mã SP nếu để trống.
fastify.post('/products/add', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const data = phanTichTruongSanPham(body) // 2. Chuẩn hóa dữ liệu sản phẩm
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
fastify.get('/products/edit/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => { 
  const productId = chuanHoaObjectId(req.params.id) //1. Lấy ID sản phẩm từ URL và chuẩn hóa thành ObjectId để truy vấn MongoDB
  // 2. Truy vấn sản phẩm theo ID trong cơ sở dữ liệu MongoDB
  const product = productId ? await fastify.mongo.db.collection('products').findOne({ _id: productId }) : null
  if (!product) return reply.status(404).send('❌ Không tìm thấy sản phẩm')
  // 3. Trả về view product_edit.pug với dữ liệu sản phẩm, người dùng hiện tại và danh sách hãng, loại, kiểu sản phẩm
  return reply.view('product_edit.pug', { product, user: req.user, brands: HANG_SAN_PHAM, categories: DANH_MUC_SAN_PHAM, productTypes: LOAI_SAN_PHAM })
})


// [Công dụng] Lưu sửa sản phẩm, không ghi đè mã SP bằng chuỗi rỗng.
fastify.post('/products/edit/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  const body = req.body || {} // 1. Lấy dữ liệu từ form gửi lên
  const updateSet = phanTichTruongSanPham(body) // 2. Chuẩn hóa dữ liệu sản phẩm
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


// [Công dụng]API  Xóa sản phẩm (chỉ Admin).
// 1. Khai báo API
fastify.get('/products/delete/:id', { preHandler: [xacThuc, laAdmin] }, async (req, reply) => {
  //2. Xóa sản phẩm trong MongoDB
  await fastify.mongo.db.collection('products').deleteOne({ _id: new ObjectId(req.params.id) })
  reply.redirect('/products') //3.Chuyển hướng về danh sách sản phẩm
})
