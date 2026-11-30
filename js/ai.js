// ИИ-архитектор: Claude превращает описание на русском в план помещений.
// Ключ API хранится только в браузере пользователя и уходит напрямую в Anthropic.
import Anthropic from 'https://cdn.jsdelivr.net/npm/@anthropic-ai/sdk@1.8.0/+esm';
import { ROOM_TYPES } from './geometry.js';

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'comment', 'rooms'],
  properties: {
    title: { type: 'string', description: 'Название листа, например «План 1 этажа»' },
    comment: { type: 'string', description: 'Короткий комментарий архитектора на русском: что сделано и почему' },
    rooms: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['name', 'type', 'x', 'y', 'w', 'h'],
        properties: {
          name: { type: 'string' },
          type: { type: 'string', enum: Object.keys(ROOM_TYPES) },
          x: { type: 'integer', description: 'левый нижний угол по оси стены, мм' },
          y: { type: 'integer', description: 'левый нижний угол по оси стены, мм' },
          w: { type: 'integer', description: 'ширина по осям стен, мм' },
          h: { type: 'integer', description: 'глубина по осям стен, мм' },
        },
      },
    },
  },
};

const SYSTEM = `Ты опытный архитектор-планировщик жилых домов и квартир. По описанию заказчика ты составляешь обмерный план этажа для AutoCAD.
План задаётся прямоугольными помещениями в миллиметрах; координаты — по осям стен, ось Y вверх.
Правила:
- Помещения не перекрываются. Соседние помещения стыкуются точно общими сторонами (одинаковые координаты), без щелей.
- Все числа кратны 100 мм.
- Каждое помещение граничит с коридором, прихожей, холлом или гостиной хотя бы одной стороной длиной от 1000 мм, иначе в него не будет двери. Двери, окна, мебель и размеры программа расставит сама.
- Прихожая должна выходить на наружную стену (там будет входная дверь). Санузлы и кладовые лучше без наружных стен; спальни, гостиная и кухня — у наружных стен.
- Реалистичные размеры: спальня 12–20 м², ванная 4–8 м², коридор шириной 1200–1600 мм, гараж на одну машину 3500×6000.
- Терраса (type "terrace") примыкает снаружи к гостиной или кухне.
- Если передан текущий план и просьба его изменить — меняй только то, о чём просят, сохраняя остальное.
Комментарий пиши кратко, по-русски.`;

export async function askClaude({ apiKey, model, prompt, currentPlan, image, onStatus }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  let content = prompt;
  if (image) {
    content = [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
      { type: 'text', text: `На изображении — план этажа (чертёж, эскиз или фото). Перенеси его в план из прямоугольных помещений:
- определи все помещения, их назначение и названия (как подписаны на плане);
- размеры бери из размерных линий и подписей площадей; если их нет — оцени по пропорциям, считая типовую межкомнатную дверь шириной 800 мм;
- сохрани взаимное расположение комнат как на изображении (верх изображения — верх плана, ось Y направлена вверх);
- помещения сложной формы разбей на прямоугольники с одинаковым названием.
${prompt ? 'Дополнительно: ' + prompt : ''}` },
    ];
  } else if (currentPlan?.rooms?.length) {
    content = `Текущий план (JSON):\n${JSON.stringify({ title: currentPlan.title, rooms: currentPlan.rooms.map(({ name, type, x, y, w, h }) => ({ name, type, x, y, w, h })) })}\n\nЗадание: ${prompt}`;
  }
  onStatus?.('Claude проектирует планировку…');
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 32000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content }],
  });
  let chars = 0;
  stream.on('text', (t) => { chars += t.length; onStatus?.(`Claude чертит… получено ${chars} символов`); });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude отказался выполнять запрос. Переформулируйте описание.');
  if (msg.stop_reason === 'max_tokens') throw new Error('Ответ получился слишком длинным. Упростите задание.');
  const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  return JSON.parse(text);
}

// ---------- Распознавание схемы / 3D-рендера ----------
const PT = { type: 'number' };
const SCHEME_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'comment', 'building_width_mm', 'walls', 'doors', 'windows', 'stairs', 'rooms', 'devices'],
  properties: {
    title: { type: 'string' },
    comment: { type: 'string' },
    building_width_mm: { type: 'number', description: 'оценка реальной ширины здания по горизонтали изображения, мм' },
    walls: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2', 'kind'], properties: { x1: PT, y1: PT, x2: PT, y2: PT, kind: { type: 'string', enum: ['exterior', 'interior'] } } } },
    doors: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['x', 'y'], properties: { x: PT, y: PT, width_mm: PT } } },
    windows: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['x1', 'y1', 'x2', 'y2'], properties: { x1: PT, y1: PT, x2: PT, y2: PT } } },
    stairs: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['x', 'y', 'w', 'h'], properties: { x: PT, y: PT, w: PT, h: PT } } },
    rooms: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['name', 'x', 'y'], properties: { name: { type: 'string' }, x: PT, y: PT } } },
    devices: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['type', 'x', 'y'], properties: { type: { type: 'string', enum: ['smoke_detector', 'heat_detector', 'flame_detector', 'manual_call_point', 'siren', 'panel', 'exit_sign', 'camera', 'other'] }, x: PT, y: PT, label: { type: 'string' } } } },
  },
};

const SCHEME_SYSTEM = `Ты инженер-проектировщик. По изображению плана этажа (обычный план, скан, фото, скриншот SCADA или 3D/изометрический рендер) ты восстанавливаешь чертёж в координатах ПИКСЕЛЕЙ этого изображения: начало — левый верхний угол, ось Y вниз. Размер изображения сообщается в задании.
Правила:
- Стены — отрезки по оси стены. На 3D-рендере стены видны объёмно: бери линию стены по её ОСНОВАНИЮ на уровне пола (нижняя кромка, где стена встречает пол), а не по верхней грани; тени и боковые грани игнорируй.
- Перечисли ВСЕ стены, включая короткие перегородки санузлов и кладовых. Длинную стену с примыканиями давай одним отрезком. Наружный контур — kind "exterior".
- Двери — центр проёма на оси стены; окна — отрезок вдоль наружной стены.
- Лестницы — прямоугольник марша (x, y, w, h).
- Помещения — название, как подписано, в точке подписи; переносы строк заменяй пробелом. Если подписи нет — не придумывай.
- Оборудование: каждый значок отдельно, точно по центру значка. Круглый белый датчик — smoke_detector (дымовой), красная коробка с кнопкой — manual_call_point (ИПР), сирена/табло — siren / exit_sign, камера — camera. Не пропускай ни одного значка.
- Кнопки, заголовки и прочий интерфейс программы — не часть плана: не включай их, но заголовок экрана используй как title.
- building_width_mm оцени по типичным размерам (дверь 900 мм, коридор 1800–2400 мм, кабинет 3000–6000 мм).
Комментарий — по-русски, кратко: что распознано и что сомнительно.`;

export async function askScheme({ apiKey, model, image, width, height, hint, onStatus }) {
  const client = new Anthropic({ apiKey, dangerouslyAllowBrowser: true });
  onStatus?.('Claude распознаёт стены и оборудование…');
  const stream = client.beta.messages.stream({
    model,
    max_tokens: 64000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    system: SCHEME_SYSTEM,
    output_config: { effort: 'high', format: { type: 'json_schema', schema: SCHEME_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: image } },
        { type: 'text', text: `Размер изображения: ${width}×${height} px. Восстанови чертёж.${hint ? ' Дополнительно: ' + hint : ''}` },
      ],
    }],
  });
  let chars = 0;
  stream.on('text', (t) => { chars += t.length; onStatus?.(`Claude чертит… ${chars} символов`); });
  const msg = await stream.finalMessage();
  if (msg.stop_reason === 'refusal') throw new Error('Claude отказался обрабатывать изображение.');
  if (msg.stop_reason === 'max_tokens') throw new Error('Слишком много объектов на изображении — обрежьте его на части.');
  return JSON.parse(msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''));
}
