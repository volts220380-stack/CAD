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
