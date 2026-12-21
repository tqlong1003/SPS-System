// ========Tồn kho sản phẩm: trừ/cộng kho khi bán, tạo mã SKU.=========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')


// Cộng/trừ tồn kho theo danh sách sản phẩm của đơn hàng (sign = 1 hoàn kho, -1 trừ kho).
async function dieuChinhTonKho(items, sign) {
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
async function giuTonKho(items) {
  const productsCol = fastify.mongo.db.collection('products')
  const reserved = []
  for (const item of items) {
    const result = await productsCol.updateOne(
      { _id: item.productId, stockQty: { $gte: item.quantity } },
      { $inc: { stockQty: -item.quantity } }
    )
    if (result.modifiedCount === 0) {
      await dieuChinhTonKho(reserved, 1)
      return { ok: false, failedItem: item }
    }
    reserved.push(item)
  }
  return { ok: true }
}

// [Công dụng]Tạo mã sản phẩm tự động và kiểm tra mã đó đã tồn tại trong MongoDB hay chưa.
async function taoMaSkuDuyNhat(col, seed) {
  let n = Number(seed) //Bước 1: Nhận giá trị khởi tạo
  for (;;) {
    const sku = `SP-${String(n).slice(-6)}` //Bước 2: Tạo mã sản phẩm theo định dạng SP-xxxxxx
    if (!(await col.findOne({ sku }, { projection: { _id: 1 } }))) return sku  //Bước 3: Kiểm tra trùng mã, Nếu mã chưa tồn tại Trả về mã sản phẩm hợp lệ.
    n++ //Bước 4: Nếu mã đã tồn tại,Tăng số lên 1 và quay lại kiểm tra.
  }
}

//xuất hàm và biến từ file JavaScript hiện tại ra bên ngoài, để những file khác trong dự án CRM có thể sử dụng chúng thông qua require().

module.exports = {
  dieuChinhTonKho,
  giuTonKho,
  taoMaSkuDuyNhat
}
