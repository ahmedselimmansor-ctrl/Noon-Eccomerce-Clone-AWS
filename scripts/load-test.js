/*
 * ============================================================================
 *  اختبار حمل — k6
 *
 *  الغرض ليس رقمًا كبيرًا في تقرير، بل التحقق من أن أهداف الأداء المعلنة في
 *  docs/04-scalability.md صحيحة تحت حمل حقيقي لا في التقدير. كل عتبة أدناه
 *  منسوخة من ذلك المستند حرفيًا، فإخفاقها يعني أن الوثيقة تكذب.
 *
 *  المسار المختبَر هو رحلة التصفّح الفعلية: صفحة رئيسية ← بحث ← صفحة منتج،
 *  بنسب تقترب مما يفعله زائر حقيقي. اختبار نقطة واحدة بأقصى معدّل يقيس تلك
 *  النقطة وحدها، ولا يكشف تفاعلات الكاش وحدود الاتصالات بين المسارات.
 *
 *  التشغيل:
 *      make load                 # الملف الشخصي الافتراضي
 *      make load PROFILE=spike   # ذروة مفاجئة
 *
 *  ملاحظة صريحة: هذا حمل على بيئة محلية بحاوية واحدة لكل خدمة. الأرقام هنا
 *  ليست سعة الإنتاج — الغرض كشف الانحدارات ونقاط الاختناق البنيوية، لا
 *  تقدير الطاقة الاستيعابية على GKE.
 * ============================================================================
 */

import http from 'k6/http';
import { check, group, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const GW = __ENV.GATEWAY_URL || 'http://localhost:8080';
const PROFILE = __ENV.PROFILE || 'default';

const businessErrors = new Rate('business_errors');
const pdpLatency = new Trend('pdp_latency', true);
const searchLatency = new Trend('search_latency', true);

const PROFILES = {
  // حمل ثابت معتدل: يكشف التسريبات وتراكم الاتصالات
  default: [
    { duration: '30s', target: 20 },
    { duration: '1m', target: 20 },
    { duration: '20s', target: 0 },
  ],
  // ذروة مفاجئة: يكشف ما إذا كان التوسّع يلحق أم أن الطابور ينفجر
  spike: [
    { duration: '10s', target: 5 },
    { duration: '15s', target: 100 },
    { duration: '45s', target: 100 },
    { duration: '20s', target: 0 },
  ],
  // نقع طويل: يكشف تسرّب الذاكرة وامتلاء مجمّعات الاتصالات ببطء
  soak: [
    { duration: '1m', target: 15 },
    { duration: '10m', target: 15 },
    { duration: '1m', target: 0 },
  ],
};

export const options = {
  stages: PROFILES[PROFILE] || PROFILES.default,
  thresholds: {
    // العتبات من docs/04-scalability.md § الأهداف
    'pdp_latency': ['p(95)<200'],
    'search_latency': ['p(95)<300'],
    // نسبة الفشل: ما دون 1% تحت حمل معتدل. أعلى منها يعني عطلًا لا بطئًا.
    'http_req_failed': ['rate<0.01'],
    'business_errors': ['rate<0.01'],
  },
};

const TERMS = ['iphone', 'samsung', 'laptop', 'آيفون', 'سماعة', 'حذاء'];

export function setup() {
  const res = http.get(`${GW}/api/v1/products?size=20`);
  if (res.status !== 200) {
    throw new Error(`الكتالوج غير متاح (${res.status}) — شغّل make up && make seed أولًا`);
  }
  const skus = (res.json('items') || []).map((p) => p.sku).filter(Boolean);
  if (skus.length === 0) {
    throw new Error('الكتالوج فارغ — شغّل make seed');
  }
  return { skus };
}

export default function (data) {
  group('home', () => {
    const res = http.get(`${GW}/api/v1/bff/home`, { tags: { name: 'home' } });
    businessErrors.add(res.status !== 200);
    check(res, { 'home 200': (r) => r.status === 200 });
  });

  sleep(Math.random() * 2);

  group('search', () => {
    const term = TERMS[Math.floor(Math.random() * TERMS.length)];
    const res = http.get(`${GW}/api/v1/search?q=${encodeURIComponent(term)}`, {
      tags: { name: 'search' },
    });
    searchLatency.add(res.timings.duration);
    businessErrors.add(res.status !== 200);
    check(res, { 'search 200': (r) => r.status === 200 });
  });

  sleep(Math.random() * 2);

  group('pdp', () => {
    const sku = data.skus[Math.floor(Math.random() * data.skus.length)];
    const res = http.get(`${GW}/api/v1/bff/pdp/${sku}`, { tags: { name: 'pdp' } });
    pdpLatency.add(res.timings.duration);
    businessErrors.add(res.status !== 200);
    check(res, {
      'pdp 200': (r) => r.status === 200,
      // الصفحة المجمّعة يجب أن تحمل المنتج فعلًا لا هيكلًا فارغًا:
      // استجابة 200 بجسم ناقص تمرّ من فحص الحالة وتكسر الواجهة.
      'pdp يحمل المنتج': (r) => Boolean(r.json('product.sku')),
    });
  });

  sleep(Math.random() * 3);
}
