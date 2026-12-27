import type { BenchRecord } from '@shared/index'

export type BenchTestId = BenchRecord['test']

export interface BenchTestMeta {
  id: BenchTestId
  zh: string
  en: string
  unit: string
  lowerBetter: boolean
}

export const BENCH_TESTS: BenchTestMeta[] = [
  { id: 'reaction', zh: '反应速度', en: 'Reaction', unit: 'ms', lowerBetter: true },
  { id: 'number', zh: '数字记忆', en: 'Number', unit: 'digits', lowerBetter: false },
  { id: 'verbal', zh: '词汇记忆', en: 'Verbal', unit: 'pts', lowerBetter: false },
  { id: 'visual', zh: '视觉记忆', en: 'Visual', unit: 'lvl', lowerBetter: false },
  { id: 'sequence', zh: '序列记忆', en: 'Sequence', unit: 'lvl', lowerBetter: false },
  { id: 'chimp', zh: '黑猩猩测试', en: 'Chimp', unit: 'nums', lowerBetter: false },
  { id: 'aim', zh: '瞄准训练', en: 'Aim', unit: 'ms', lowerBetter: true },
  { id: 'typing', zh: '打字测速', en: 'Typing', unit: 'WPM', lowerBetter: false },
]

export const VERBAL_WORDS: string[] = [
  'abandon','ability','abstract','academy','account','achieve','acoustic','acquire','adapter','address',
  'advance','aerosol','algebra','ambient','amplify','analog','anchor','ancient','android','antenna',
  'archive','arrange','arsenal','article','asphalt','attempt','auction','auditor','aurora','average',
  'balance','balcony','balloon','banquet','barrier','battery','beaker','bearing','beneath','bicycle',
  'binary','biology','blanket','blossom','bonfire','boolean','borough','boulder','bracket','brevity',
  'brigade','bristle','browser','buoyant','cabinet','cadence','caliber','callout','camphor','canopy',
  'capsule','caption','caravan','carbide','cascade','catalog','caution','cavalry','ceiling','celsius',
  'ceramic','chamber','channel','chapter','charter','chassis','chemist','chimney','circuit','citadel',
  'clarity','classic','climate','cluster','cobalt','codex','coexist','collect','colonel','combine',
  'comfort','command','compact','compass','compile','complex','compose','compute','concave','concept',
  'concert','condense','conduit','confine','confirm','connect','console','consume','contact','contain',
  'context','contour','control','convert','corneal','corolla','coroner','corridor','cottage','counter',
  'courier','cradle','crimson','crystal','culprit','culture','curious','current','curtain','cushion',
  'cyclone','cymbal','cypress','databank','decimal','declare','default','defense','deficit','deliver',
  'density','deposit','derived','desktop','destiny','develop','diagram','diamond','dictate','diffuse',
  'digital','dignity','dilemma','diploma','disable','discard','discuss','display','dispute','distant',
  'diverse','divisor','dolphin','dormant','drafted','drastic','drizzle','dynamic','earnest','eclipse',
  'economy','edition','elastic','element','elevate','ellipse','embargo','emerald','emerge','emitter',
  'empathy','emperor','empower','enclave','encoder','endorse','enforce','enhance','enigma','entropy',
  'episode','equinox','erosion','essence','estuary','eternal','ethical','evident','exhibit','expanse',
  'explain','explore','extract','eyebrow','factory','faculty','falcon','fantasy','feather','feature',
  'federal','ferment','ferrule','fiction','fifteen','figment','filament','filter','finance','firefly',
  'fixture','flannel','flicker','flounder','flutter','foliage','formula','fortress','forward','foundry',
  'fractal','fragile','freight','frigate','fulcrum','furnace','further','gallery','garland','garment',
  'gateway','gazelle','general','generic','genesis','genuine','geology','gesture','glacier','glimpse',
  'gondola','granite','graphic','gravity','griffin','grocery','habitat','halcyon','hallway','hammock',
  'handful','harbor','harmony','harvest','hashtag','widehat','hazelnut','heading','heather','helpful',
  'herald','hexagon','highway','history','holiday','horizon','hostile','hundred','hydrant','iceberg',
  'igniter','imagine','immerse','impulse','inbound','incense','include','indexed','inertia','inferno',
  'inhibit','initial','inquire','insight','inspect','install','instant','integer','intense','interim',
  'invoice','isotope','iterate','jasmine','javelin','journal','journey','jubilee','jukebox','junction',
  'juniper','justice','karaoke','kestrel','keynote','keyword','kilowatt','kinetic','kingdom','kitchen',
  'knuckle','labyrinth','lantern','lattice','laundry','leather','lecture','legible','leisure','leopard',
  'lexical','liberty','library','license','limiter','lineage','lobster','logical','lullaby','luminous',
  'machine','magenta','magneto','mailbox','mammoth','mandate','mansion','margins','mariner','marquee',
  'marshal','masonry','massive','mastery','matches','maximum','meadows','measure','medical','melodic',
  'memoirs','mention','mercury','meridian','message','methane','metrics','microbe','migrant','mileage',
  'mineral','minimal','miracle','mission','mixture','modular','monitor','monsoon','morning','mosaics',
]

export const TYPING_CORPUS: Record<'code' | 'english' | 'zh', string[]> = {
  code: [
    `function binarySearch(nums: number[], target: number): number {\n  let lo = 0, hi = nums.length - 1;\n  while (lo <= hi) {\n    const mid = (lo + hi) >>> 1;\n    if (nums[mid] === target) return mid;\n    if (nums[mid] < target) lo = mid + 1;\n    else hi = mid - 1;\n  }\n  return -1;\n}`,
    `export async function retry<T>(fn: () => Promise<T>, tries = 3): Promise<T> {\n  let lastErr: unknown;\n  for (let i = 0; i < tries; i++) {\n    try { return await fn(); } catch (err) { lastErr = err; }\n  }\n  throw lastErr;\n}`,
    `struct Vec2 { float x, y; };\nfloat dot(Vec2 a, Vec2 b) { return a.x * b.x + a.y * b.y; }\nVec2 lerp(Vec2 a, Vec2 b, float t) {\n  return { a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t };\n}`,
    `def top_k_frequent(items: list[str], k: int) -> list[str]:\n    counts: dict[str, int] = {}\n    for x in items:\n        counts[x] = counts.get(x, 0) + 1\n    return sorted(counts, key=lambda key: -counts[key])[:k]`,
  ],
  english: [
    'Programs must be written for people to read, and only incidentally for machines to execute. Clear abstractions reduce cognitive load and keep complex systems maintainable over years of change.',
    'Modern browsers blend layout engines, rasterizers, network stacks, and just-in-time compilers into a single responsive shell. Measuring frame budgets and input latency helps keep every interaction crisp.',
    'Fitts law models the time required to move rapidly to a target area as a function of the ratio between distance and width. Throughput combines speed and accuracy into bits per second.',
    'Caching trades a small amount of fast memory for dramatic reductions in latency. Spatial and temporal locality explain why hierarchical caches make sequential scans orders of magnitude faster.',
  ],
  zh: [
    '计算机系统中的局部性原理指出，程序倾向于重复访问最近使用过的数据，以及与当前位置相邻的内存地址。多级缓存正是利用时间局部性与空间局部性显著降低访存延迟。',
    '操作系统通过虚拟内存为每个进程提供独立且连续的地址空间。页表与快表相互配合，将虚拟地址高效转换为物理页帧，同时实现进程隔离、按需分页与写时复制。',
    '好的软件设计追求克制与清晰，将复杂性隔离在稳定边界之内。减少不必要的视觉噪声与多余交互，才能让工具在高频使用中保持轻快、准确与专注。',
    '快速傅里叶变换把离散傅里叶变换的时间复杂度从平方级降到线性对数级，使音频频谱分析、图像处理与信号滤波能够在普通设备上实时完成。',
  ],
}
