import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';

/**
 * سجل تدقيق الإجراءات الإدارية.
 *
 * <p>ثماني نقاط كتابة إدارية موزّعة على ثلاث خدمات كانت بلا أثر: من غيّر
 * سعرًا، ومن أرشف منتجًا، ومن ألغى طلبًا — لا جواب. في متجر حقيقي هذا سؤال
 * محاسبي وقانوني لا فضول تشغيلي: تسوية نزاع مع بائع أو مراجعة ضريبية تبدأ
 * منه.
 *
 * <p><b>لماذا عند الحافة لا داخل كل خدمة:</b> البوابة هي النقطة الوحيدة التي
 * تمرّ بها كل الإجراءات الإدارية، وهي التي تعرف هوية المنفِّذ أصلًا (الخدمات
 * الخلفية ترى ترويسة لا جلسة). التسجيل هنا يعني تغطية كاملة بمكان واحد،
 * وتغطية أي مسار إداري جديد تلقائيًا — بينما التسجيل في كل خدمة يعني ثماني
 * نسخ من المنطق، وسابعة تُنسى.
 *
 * <p><b>ما لا يفعله:</b> لا يسجّل القراءات — سردُ منتجات ليس إجراءً. ولا
 * يسجّل جسم الطلب كاملًا: قد يحمل بيانات شخصية، وسجل التدقيق نفسه يصبح
 * عندئذٍ مسؤولية. نسجّل من وماذا وأين ومتى والنتيجة.
 */

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface AdminAuditEntry {
  at: string;
  actorId: string;
  actorRoles: string;
  method: string;
  path: string;
  status: number;
  durationMs: number;
  requestId: string;
  ip: string;
  userAgent: string;
}

async function plugin(app: FastifyInstance): Promise<void> {
  app.addHook('onResponse', async (req: FastifyRequest, reply: FastifyReply) => {
    if (!req.url.startsWith('/api/v1/admin')) return;
    if (!MUTATING.has(req.method)) return;

    const entry: AdminAuditEntry = {
      at: new Date().toISOString(),
      actorId: req.user?.id ?? 'anonymous',
      actorRoles: req.user?.roles.join(',') ?? '',
      method: req.method,
      // بلا سلسلة الاستعلام: قد تحمل مصطلح بحث يخصّ عميلًا
      path: req.url.split('?')[0] ?? req.url,
      status: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime),
      requestId: req.id,
      ip: req.ip,
      userAgent: String(req.headers['user-agent'] ?? '').slice(0, 200),
    };

    /*
     * سطر بمستوى info ووسم ثابت `audit`. الوجهة Cloud Logging، ومن هناك
     * إما مرشِّح سجل (log sink) إلى BigQuery للاحتفاظ الطويل أو تنبيه على
     * أنماط بعينها.
     *
     * السجل لا قاعدة بيانات: كتابة صف تدقيق داخل معاملة العملية تربط نجاح
     * الإجراء بنجاح تسجيله — فيفشل تغيير سعر مشروع لأن جدول التدقيق ممتلئ.
     * والفصل يجعل التدقيق يتبع دورة حياة السجلات لا دورة حياة التطبيق.
     */
    req.log.info({ audit: entry, event: 'admin.action' }, 'admin action');
  });
}

export const adminAuditPlugin = fp(plugin, { name: 'admin-audit' });
