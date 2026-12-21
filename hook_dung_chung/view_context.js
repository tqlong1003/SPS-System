//================== Hook bọc reply.view: tự nạp các biến dùng chung cho mọi trang.===========

//sử dụng require() để import (nạp) các module từ những file khác nhau vào một file JavaScript hiện tại
const fastify = require('../app')
const { demThongBaoChuaDoc } = require('../nghiep_vu/announcements')
const { demBanGiaoChoDuyet, demKhachChoPhanCongLai, demKhachChuaPhanCong, layNhanVienChuaCoNguoiPhu, layTrangThaiLamViecCuaToi } = require('../nghiep_vu/handover')
const { layNhanVienHoTro } = require('../nghiep_vu/portal')
const { demNhacLichHomNay } = require('../nghiep_vu/reminders')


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
      if (ctx.supportStaff === undefined) extra.supportStaff = await layNhanVienHoTro(ctx.user.id)
      // Số thông báo chưa đọc -> hiện huy hiệu trên menu (view nào tự truyền thì giữ nguyên)
      if (ctx.unreadAnnouncementCount === undefined) extra.unreadAnnouncementCount = await demThongBaoChuaDoc(ctx.user.id)
      ctx = { ...ctx, ...extra }
    }
    // Admin: số yêu cầu bàn giao đang chờ duyệt -> huy hiệu trên menu "Bàn giao KH"
    if (ctx.user && ctx.user.role === 'admin' && ctx.pendingHandoverCount === undefined) {
      ctx = { ...ctx, pendingHandoverCount: await demBanGiaoChoDuyet() }
    }
    // Admin: danh sách nhân viên chưa có chăm sóc phụ -> cảnh báo đỏ ở menu, trang tổng quan và danh sách tài khoản
    if (ctx.user && ctx.user.role === 'admin' && ctx.noBackupStaff === undefined) {
      ctx = { ...ctx, noBackupStaff: await layNhanVienChuaCoNguoiPhu() }
    }
    if (ctx.user && ctx.user.role === 'admin' && ctx.unassignedCustomerCount === undefined) {
      ctx = { ...ctx, unassignedCustomerCount: await demKhachChuaPhanCong() }
    }
    if (ctx.user && ctx.user.role === 'admin' && ctx.pendingReassignCount === undefined) {
      ctx = { ...ctx, pendingReassignCount: await demKhachChoPhanCongLai() }
    }
    // Nhân viên / admin: biết mình đang "tạm vắng" để hiện nút "Tôi đã đi làm lại" ở menu
    if (ctx.user && ctx.user.role !== 'customer' && ctx.myAvailability === undefined) {
      ctx = { ...ctx, myAvailability: await layTrangThaiLamViecCuaToi(ctx.user.id) }
    }
    if (ctx.user && ctx.user.role !== 'customer' && ctx.todayReminderCount === undefined) {
      ctx = { ...ctx, todayReminderCount: await demNhacLichHomNay(req) }
    }
    return originalView.call(this, template, ctx, opts)
  }
})
