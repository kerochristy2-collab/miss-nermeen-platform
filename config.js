/**
 * إعدادات الربط السحابي (Google Apps Script + Google Drive)
 *
 * بعد نشر كود google-apps-script/Code.gs كـ Web App من حساب جوجل الخاص بك:
 * ضع رابط الـ Web App هنا داخل scriptUrl (مثال: "https://script.google.com/macros/s/AKfycb.../exec")
 * وبمجرد حفظ هذا الملف على GitHub، كل أجهزة الطلبة وأولياء الأمور ستتصل تلقائياً بنفس قاعدة البيانات!
 *
 * ملاحظة: يمكنك أيضاً إدخال الرابط مباشرة من "لوحة الأدمن ← إعدادات السحابة و Google Drive"
 * ونسخ رابط المشاركة المربوط بالسحابة للطلبة.
 */
window.PLATFORM_CLOUD_CONFIG = {
  // رابط Google Apps Script Web App الخاص بالمنصة (مربوط تلقائياً لكل الأجهزة)
  scriptUrl: 'https://script.google.com/macros/s/AKfycbwYaCT4XG0sjPx7_BEMxDwCzharn3u6cq99IV40HzVFlRtH5_GY80Vj6C1SiLDjdt88/exec',

  // مفتاح حماية اختياري (يجب أن يطابق PLATFORM_API_KEY داخل Code.gs إن تم تفعيله)
  apiKey: '',

  // فترة المزامنة التلقائية بالمللي ثانية (8000 = كل 8 ثواني لسرعة ظهور التعديلات على كل الأجهزة)
  pollIntervalMs: 8000
};
