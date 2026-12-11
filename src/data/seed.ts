import {
  calculateElapsedTimeSec,
  calculateElevationGainMetres,
  calculateMovingTimeSec,
  calculateSpeedStats,
  calculateTrackDistanceMetres,
  computeElevationSparkline,
  haversineDistanceMetres,
  simplifyRouteToPublicPolyline,
} from '../domain/analytics';
import { applyPrivacyZones, createPrivacyZone } from '../domain/privacyZones';
import {
  asActionHash,
  asAgentPubKey,
  asEntryHash,
  type ActionHashB64,
  type ActivityEntry,
  type ActivityType,
  type ActivityVisibility,
  type AgentPubKeyB64,
  type AthleteProfileEntry,
  type ClubEntry,
  type CommentRecord,
  type DemoHubMetadata,
  type FollowLink,
  type GPSPoint,
  type HolochainRecord,
  type KudosLink,
  type PrivacyZone,
  type PrivateActivityData,
} from '../domain/types';

export interface RouteTemplate {
  name: string;
  /** Land-based [lat, lng, relativeElevationMetres] waypoints */
  waypoints: Array<[number, number, number]>;
  isLoop: boolean;
}

export interface OutdoorHub extends DemoHubMetadata {
  landmarkNames: string[];
  routeTemplates: RouteTemplate[];
}

export const INTERNATIONAL_OUTDOOR_HUBS: readonly OutdoorHub[] = [
  {
    id: 'lake-district',
    name: 'Keswick & Lake District',
    region: 'Cumbria',
    country: 'United Kingdom',
    terrainStyle: 'Mountain valley & fells',
    lat: 54.6013,
    lng: -3.1347,
    baseElevationM: 92,
    landmarkNames: ['Threlkeld Railway Path', 'Whinlatter Forest', 'Borrowdale Valley', 'Latrigg Fell'],
    routeTemplates: [
      {
        name: 'Keswick to Threlkeld Valley',
        isLoop: false,
        waypoints: [
          [54.6015, -3.1325, 0],
          [54.6042, -3.1185, 18],
          [54.6078, -3.1012, 34],
          [54.6115, -3.0815, 58],
          [54.6148, -3.0628, 86],
          [54.6192, -3.0475, 128],
          [54.6238, -3.0382, 165],
        ],
      },
      {
        name: 'Whinlatter Pass & Braithwaite Ridge',
        isLoop: true,
        waypoints: [
          [54.6022, -3.1415, 0],
          [54.6048, -3.1665, 22],
          [54.6075, -3.1924, 145],
          [54.6112, -3.2185, 295],
          [54.6178, -3.2268, 342],
          [54.6242, -3.2045, 240],
          [54.6185, -3.1752, 95],
          [54.6095, -3.1538, 30],
          [54.6026, -3.1422, 2],
        ],
      },
      {
        name: 'Latrigg & Skiddaw Foothills',
        isLoop: false,
        waypoints: [
          [54.6028, -3.1332, 0],
          [54.6085, -3.1288, 65],
          [54.6142, -3.1205, 172],
          [54.6198, -3.1124, 288],
          [54.6252, -3.1215, 345],
          [54.6295, -3.1342, 412],
        ],
      },
    ],
  },
  {
    id: 'chamonix',
    name: 'Chamonix-Mont-Blanc',
    region: 'Auvergne-Rhône-Alpes',
    country: 'France',
    terrainStyle: 'Alpine pass',
    lat: 45.9237,
    lng: 6.8694,
    baseElevationM: 1035,
    landmarkNames: ['Petit Balcon Nord', 'Col des Montets', 'Argentière Valley', 'Les Praz Forest'],
    routeTemplates: [
      {
        name: 'Chamonix to Argentière Valley Trail',
        isLoop: false,
        waypoints: [
          [45.9237, 6.8694, 0],
          [45.9325, 6.8832, 32],
          [45.9412, 6.8965, 78],
          [45.9524, 6.9098, 125],
          [45.9648, 6.9214, 178],
          [45.9785, 6.9292, 240],
        ],
      },
      {
        name: 'Petit Balcon Sud & Les Praz Loop',
        isLoop: true,
        waypoints: [
          [45.9242, 6.8685, 0],
          [45.9348, 6.8742, 118],
          [45.9462, 6.8868, 224],
          [45.9558, 6.9012, 268],
          [45.9495, 6.9058, 140],
          [45.9385, 6.8915, 62],
          [45.9288, 6.8785, 24],
          [45.9244, 6.8692, 4],
        ],
      },
      {
        name: 'Col des Montets Switchbacks',
        isLoop: false,
        waypoints: [
          [45.9762, 6.9265, 195],
          [45.9845, 6.9248, 265],
          [45.9932, 6.9215, 345],
          [46.0018, 6.9232, 428],
          [46.0112, 6.9318, 495],
        ],
      },
    ],
  },
  {
    id: 'girona',
    name: 'Girona',
    region: 'Catalonia',
    country: 'Spain',
    terrainStyle: 'Coastal ridge & limestone hills',
    lat: 41.9794,
    lng: 2.8214,
    baseElevationM: 76,
    landmarkNames: ['Rocacorba', 'Els Àngels', 'Gavarres Massif', 'Carrilet Greenway'],
    routeTemplates: [
      {
        name: 'Els Àngels Climb & Madremanya Loop',
        isLoop: true,
        waypoints: [
          [41.9812, 2.8255, 0],
          [41.9838, 2.8482, 85],
          [41.9845, 2.8745, 248],
          [41.9852, 2.9052, 405],
          [41.9924, 2.9315, 260],
          [42.0085, 2.9125, 118],
          [42.0042, 2.8725, 68],
          [41.9918, 2.8425, 30],
          [41.9818, 2.8262, 3],
        ],
      },
      {
        name: 'Rocacorba Foothills Out-and-Back',
        isLoop: false,
        waypoints: [
          [41.9885, 2.8152, 0],
          [42.0062, 2.7965, 42],
          [42.0258, 2.7742, 115],
          [42.0442, 2.7525, 235],
          [42.0612, 2.7345, 420],
          [42.0725, 2.7185, 595],
        ],
      },
      {
        name: 'Carrilet Greenway & Quart Valley',
        isLoop: false,
        waypoints: [
          [41.9765, 2.8225, 0],
          [41.9612, 2.8332, 18],
          [41.9445, 2.8425, 34],
          [41.9268, 2.8518, 52],
          [41.9082, 2.8615, 74],
        ],
      },
    ],
  },
  {
    id: 'boulder',
    name: 'Boulder',
    region: 'Colorado',
    country: 'United States',
    terrainStyle: 'High plateau & foothills',
    lat: 40.015,
    lng: -105.2705,
    baseElevationM: 1655,
    landmarkNames: ['Flagstaff Mountain', 'Mesa Trail', 'Lefthand Canyon', 'Boulder Creek Path'],
    routeTemplates: [
      {
        name: 'Flagstaff Mountain Switchbacks',
        isLoop: false,
        waypoints: [
          [40.0085, -105.2845, 0],
          [40.0042, -105.2948, 125],
          [39.9998, -105.3025, 265],
          [40.0022, -105.3112, 385],
          [39.9975, -105.3208, 498],
        ],
      },
      {
        name: 'Mesa Trail & Chautauqua Foothills',
        isLoop: false,
        waypoints: [
          [39.9992, -105.2815, 0],
          [39.9865, -105.2852, 72],
          [39.9728, -105.2838, 134],
          [39.9585, -105.2812, 168],
          [39.9442, -105.2845, 212],
        ],
      },
      {
        name: 'North Boulder & Niwot Gravel Circuit',
        isLoop: true,
        waypoints: [
          [40.0285, -105.2652, 0],
          [40.0565, -105.2585, 38],
          [40.0825, -105.2365, 62],
          [40.0942, -105.1985, 32],
          [40.0685, -105.1842, 12],
          [40.0422, -105.2125, 18],
          [40.0292, -105.2638, 2],
        ],
      },
    ],
  },
  {
    id: 'squamish',
    name: 'Squamish',
    region: 'British Columbia',
    country: 'Canada',
    terrainStyle: 'Forest trail network & coastal granite',
    lat: 49.7016,
    lng: -123.1558,
    baseElevationM: 28,
    landmarkNames: ['Alice Lake Trails', 'Mamquam Forest Road', 'Paradise Valley', 'Garibaldi Highlands'],
    routeTemplates: [
      {
        name: 'Garibaldi Highlands to Alice Lake',
        isLoop: true,
        waypoints: [
          [49.7385, -123.1285, 80],
          [49.7525, -123.1225, 172],
          [49.7685, -123.1185, 255],
          [49.7812, -123.1222, 232],
          [49.7765, -123.1348, 168],
          [49.7612, -123.1392, 118],
          [49.7448, -123.1355, 88],
          [49.7388, -123.1288, 82],
        ],
      },
      {
        name: 'Paradise Valley Forest Corridor',
        isLoop: false,
        waypoints: [
          [49.7695, -123.1492, 24],
          [49.7862, -123.1538, 48],
          [49.8045, -123.1585, 86],
          [49.8218, -123.1642, 134],
          [49.8392, -123.1715, 198],
        ],
      },
      {
        name: 'Mamquam River Gravel Climb',
        isLoop: false,
        waypoints: [
          [49.7195, -123.1365, 12],
          [49.7235, -123.1125, 78],
          [49.7262, -123.0845, 185],
          [49.7295, -123.0585, 312],
          [49.7342, -123.0342, 445],
        ],
      },
    ],
  },
  {
    id: 'queenstown',
    name: 'Queenstown',
    region: 'Otago',
    country: 'New Zealand',
    terrainStyle: 'Alpine lake & mountain valley',
    lat: -45.0312,
    lng: 168.6626,
    baseElevationM: 310,
    landmarkNames: ['Ben Lomond Track', 'Frankton Arm Shoreline', 'Shotover River Trail', 'Arrowtown Gorge'],
    routeTemplates: [
      {
        name: 'Frankton Arm Lakeshore Track',
        isLoop: false,
        waypoints: [
          [-45.0322, 168.6648, 0],
          [-45.0338, 168.6785, 8],
          [-45.0325, 168.6932, 14],
          [-45.0285, 168.7088, 12],
          [-45.0235, 168.7235, 18],
          [-45.0192, 168.7368, 22],
        ],
      },
      {
        name: 'Ben Lomond Ridge Ascent',
        isLoop: false,
        waypoints: [
          [-45.0285, 168.6552, 22],
          [-45.0218, 168.6475, 165],
          [-45.0142, 168.6382, 315],
          [-45.0068, 168.6295, 468],
          [-44.9992, 168.6225, 610],
        ],
      },
      {
        name: 'Arrowtown & Shotover River Gravel',
        isLoop: true,
        waypoints: [
          [-44.9425, 168.8312, 95],
          [-44.9565, 168.8145, 72],
          [-44.9722, 168.7985, 58],
          [-44.9852, 168.7825, 45],
          [-44.9795, 168.8065, 82],
          [-44.9625, 168.8265, 112],
          [-44.9432, 168.8318, 96],
        ],
      },
    ],
  },
  {
    id: 'matsumoto',
    name: 'Matsumoto',
    region: 'Nagano',
    country: 'Japan',
    terrainStyle: 'Mountain valley & cedar passes',
    lat: 36.238,
    lng: 137.972,
    baseElevationM: 592,
    landmarkNames: ['Azusa Riverbank', 'Alps Park Ridge', 'Utsukushigahara Climb', 'Asama Onsen Hills'],
    routeTemplates: [
      {
        name: 'Azusa River Valley Path',
        isLoop: false,
        waypoints: [
          [36.2395, 137.9542, 0],
          [36.2462, 137.9345, 24],
          [36.2518, 137.9125, 56],
          [36.2575, 137.8895, 92],
          [36.2642, 137.8685, 138],
        ],
      },
      {
        name: 'Alps Park & Asama Foothills Loop',
        isLoop: true,
        waypoints: [
          [36.2442, 137.9685, 10],
          [36.2565, 137.9565, 128],
          [36.2692, 137.9688, 195],
          [36.2715, 137.9895, 165],
          [36.2612, 137.9965, 92],
          [36.2488, 137.9842, 32],
          [36.2445, 137.9692, 12],
        ],
      },
      {
        name: 'Utsukushigahara Cedar Pass',
        isLoop: false,
        waypoints: [
          [36.2425, 138.0045, 45],
          [36.2468, 138.0285, 185],
          [36.2412, 138.0512, 342],
          [36.2348, 138.0745, 515],
        ],
      },
    ],
  },
  {
    id: 'bariloche',
    name: 'San Carlos de Bariloche',
    region: 'Río Negro',
    country: 'Argentina',
    terrainStyle: 'Patagonian ridge & lake loops',
    lat: -41.1335,
    lng: -71.3103,
    baseElevationM: 770,
    landmarkNames: ['Cerro Otto Ridge', 'Llao Llao Peninsula', 'Lago Gutiérrez Valley', 'Avenida Bustillo'],
    routeTemplates: [
      {
        name: 'Cerro Otto Pine Forest Climb',
        isLoop: false,
        waypoints: [
          [-41.1355, -71.3315, 12],
          [-41.1418, -71.3442, 138],
          [-41.1472, -71.3568, 285],
          [-41.1518, -71.3692, 412],
          [-41.1485, -71.3795, 520],
        ],
      },
      {
        name: 'Lago Gutiérrez Valley Gravel',
        isLoop: false,
        waypoints: [
          [-41.1565, -71.3625, 25],
          [-41.1712, -71.3845, 48],
          [-41.1865, -71.4012, 72],
          [-41.2018, -71.4125, 118],
          [-41.2152, -71.4218, 162],
        ],
      },
      {
        name: 'Llao Llao Forest Circuit',
        isLoop: true,
        waypoints: [
          [-41.0575, -71.5295, 15],
          [-41.0502, -71.5442, 68],
          [-41.0445, -71.5592, 112],
          [-41.0528, -71.5648, 84],
          [-41.0622, -71.5525, 52],
          [-41.0645, -71.5378, 34],
          [-41.0578, -71.5302, 16],
        ],
      },
    ],
  },
  {
    id: 'stellenbosch',
    name: 'Stellenbosch',
    region: 'Western Cape',
    country: 'South Africa',
    terrainStyle: 'Mountain valley & vineyard gravel',
    lat: -33.9321,
    lng: 18.8602,
    baseElevationM: 136,
    landmarkNames: ['Jonkershoek Valley', 'Helshoogte Pass', 'Banhoek Conservancy', 'Blaauwklippen Vineyards'],
    routeTemplates: [
      {
        name: 'Jonkershoek Nature Reserve Loop',
        isLoop: true,
        waypoints: [
          [-33.9412, 18.8845, 32],
          [-33.9565, 18.9125, 118],
          [-33.9725, 18.9385, 235],
          [-33.9842, 18.9592, 342],
          [-33.9785, 18.9412, 245],
          [-33.9628, 18.9165, 132],
          [-33.9418, 18.8852, 34],
        ],
      },
      {
        name: 'Helshoogte Pass & Banhoek Climb',
        isLoop: false,
        waypoints: [
          [-33.9305, 18.8685, 0],
          [-33.9225, 18.8912, 95],
          [-33.9165, 18.9145, 224],
          [-33.9128, 18.9365, 295],
          [-33.9045, 18.9585, 218],
        ],
      },
      {
        name: 'Blaauwklippen Vineyard Gravel',
        isLoop: true,
        waypoints: [
          [-33.9485, 18.8565, 0],
          [-33.9685, 18.8625, 42],
          [-33.9842, 18.8745, 98],
          [-33.9795, 18.8465, 58],
          [-33.9612, 18.8415, 22],
          [-33.9492, 18.8558, 2],
        ],
      },
    ],
  },
  {
    id: 'inverness',
    name: 'Inverness & Great Glen',
    region: 'Scottish Highlands',
    country: 'United Kingdom',
    terrainStyle: 'Riverside loop & highland glens',
    lat: 57.4778,
    lng: -4.2247,
    baseElevationM: 22,
    landmarkNames: ['River Ness Islands', 'Craig Phadrig', 'Great Glen Way', 'Dores South Road'],
    routeTemplates: [
      {
        name: 'River Ness & Caledonian Canal Loop',
        isLoop: true,
        waypoints: [
          [57.4755, -4.2275, 0],
          [57.4652, -4.2368, 8],
          [57.4548, -4.2495, 16],
          [57.4462, -4.2625, 22],
          [57.4545, -4.2682, 26],
          [57.4668, -4.2542, 18],
          [57.4768, -4.2405, 10],
          [57.4758, -4.2282, 2],
        ],
      },
      {
        name: 'Craig Phadrig & Abriachan Forest',
        isLoop: false,
        waypoints: [
          [57.4772, -4.2485, 15],
          [57.4765, -4.2685, 112],
          [57.4685, -4.2945, 178],
          [57.4542, -4.3285, 245],
          [57.4395, -4.3612, 295],
        ],
      },
      {
        name: 'South Loch Ness Road to Dores',
        isLoop: false,
        waypoints: [
          [57.4625, -4.2345, 12],
          [57.4425, -4.2585, 48],
          [57.4215, -4.2845, 86],
          [57.4012, -4.3085, 62],
          [57.3818, -4.3295, 34],
        ],
      },
    ],
  },
] as const;

export interface SeededDemoDataset {
  localDemoId: string;
  currentAgent: AgentPubKeyB64;
  activeHub: DemoHubMetadata;
  profiles: Array<HolochainRecord<AthleteProfileEntry>>;
  activities: Array<HolochainRecord<ActivityEntry>>;
  privateDataByHash: Record<string, PrivateActivityData>;
  privacyZones: PrivacyZone[];
  kudos: KudosLink[];
  comments: CommentRecord[];
  follows: FollowLink[];
  clubs: Array<HolochainRecord<ClubEntry>>;
  demoRecordHashes: string[];
}

function createPrng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function generateDemoHash(prefix: string, rand: () => number = Math.random): string {
  let suffix = '';
  for (let i = 0; i < 36; i += 1) {
    suffix += B64_CHARS[Math.floor(rand() * B64_CHARS.length)];
  }
  return `${prefix}_${suffix}`;
}

export function createDemoActionHash(rand: () => number = Math.random): ActionHashB64 {
  return asActionHash(generateDemoHash('demo_uhCkk', rand));
}

export function createDemoEntryHash(rand: () => number = Math.random): ReturnType<typeof asEntryHash> {
  return asEntryHash(generateDemoHash('demo_uhCEk', rand));
}

export function createDemoAgentKey(slug: string, rand: () => number = Math.random): AgentPubKeyB64 {
  return asAgentPubKey(generateDemoHash(`demo_agent_${slug}`, rand));
}

interface AthleteSeedSpec {
  slug: string;
  displayName: string;
  bio: string;
  favouriteSports: ActivityType[];
  weeklyDistanceGoalKm: number;
  primaryDevice: string;
  cyclingDevice: string;
}

const ATHLETE_SPECS: readonly AthleteSeedSpec[] = [
  {
    slug: 'me',
    displayName: 'Callum Fraser',
    bio: 'Trail runner and weekend gravel cyclist keeping my training logs local-first and ad-free.',
    favouriteSports: ['running', 'gravel_cycling', 'hiking'],
    weeklyDistanceGoalKm: 55,
    primaryDevice: 'Garmin Forerunner 965',
    cyclingDevice: 'Garmin Edge 840',
  },
  {
    slug: 'amara',
    displayName: 'Amara Okafor',
    bio: 'Endurance road cyclist chasing mountain passes, smooth tarmac, and good espresso stops.',
    favouriteSports: ['road_cycling', 'gravel_cycling', 'indoor_cycling'],
    weeklyDistanceGoalKm: 180,
    primaryDevice: 'Wahoo ELEMNT BOLT',
    cyclingDevice: 'Wahoo ELEMNT BOLT',
  },
  {
    slug: 'freya',
    displayName: 'Freya Lindqvist',
    bio: 'Skyrunner and mountain hiker exploring ridgelines at dawn before work.',
    favouriteSports: ['running', 'hiking', 'walking'],
    weeklyDistanceGoalKm: 65,
    primaryDevice: 'Coros APEX 2 Pro',
    cyclingDevice: 'Coros APEX 2 Pro',
  },
  {
    slug: 'mateo',
    displayName: 'Mateo Alvarez',
    bio: 'Singletrack builder and backcountry mountain biker. Steep climbs, technical descents.',
    favouriteSports: ['mountain_biking', 'gravel_cycling', 'hiking'],
    weeklyDistanceGoalKm: 95,
    primaryDevice: 'Garmin Edge 540',
    cyclingDevice: 'Garmin Edge 540',
  },
  {
    slug: 'kenji',
    displayName: 'Kenji Takahashi',
    bio: 'Marathon training block with a focus on aerobic base and steady cadence.',
    favouriteSports: ['running', 'swimming', 'walking'],
    weeklyDistanceGoalKm: 75,
    primaryDevice: 'Garmin Forerunner 265',
    cyclingDevice: 'Garmin Forerunner 265',
  },
  {
    slug: 'niamh',
    displayName: 'Niamh Gallagher',
    bio: 'Gravel bikepacker mapping quiet forest lanes and bridleways.',
    favouriteSports: ['gravel_cycling', 'road_cycling', 'hiking'],
    weeklyDistanceGoalKm: 140,
    primaryDevice: 'Wahoo ELEMNT ROAM',
    cyclingDevice: 'Wahoo ELEMNT ROAM',
  },
  {
    slug: 'soren',
    displayName: 'Søren Halvorsen',
    bio: 'All-weather mountain hiker and occasional trail runner. No bad weather, just layers.',
    favouriteSports: ['hiking', 'running', 'walking'],
    weeklyDistanceGoalKm: 45,
    primaryDevice: 'Suunto Vertical',
    cyclingDevice: 'Suunto Vertical',
  },
  {
    slug: 'priya',
    displayName: 'Priya Nair',
    bio: 'Triathlete balancing early swims, tempo road loops, and relaxed Sunday recovery jogs.',
    favouriteSports: ['road_cycling', 'running', 'swimming'],
    weeklyDistanceGoalKm: 110,
    primaryDevice: 'Garmin Fenix 7 Pro',
    cyclingDevice: 'Garmin Edge 1040',
  },
];

function catmullRom(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return (
    0.5 *
    (2 * p1 +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3)
  );
}

interface GeneratedTrackResult {
  rawGpsTrack: GPSPoint[];
  publicRoutePoints: Array<[number, number]>;
  maskedPointCount: number;
  privacyZoneApplied: boolean;
  distanceMetres: number;
  movingTimeSec: number;
  elapsedTimeSec: number;
  elevationGainMetres: number;
  avgSpeedMps: number;
  maxSpeedMps: number;
  avgHeartRateBpm?: number;
  avgPowerWatts?: number;
  avgCadenceRpm?: number;
}

/**
 * Generates a realistic land-based GPS track by interpolating curated hub waypoints
 * with Catmull-Rom splines, realistic elevation profiles, and optional sensor streams.
 */
export function generateSyntheticTrack(params: {
  hub: OutdoorHub;
  templateIndex?: number;
  activityType: ActivityType;
  targetDistanceKm: number;
  startedAt: number;
  includeHeartRate: boolean;
  includePower: boolean;
  includeCadence: boolean;
  privacyZones?: PrivacyZone[];
  applyZonesToPublic?: boolean;
  rand: () => number;
}): GeneratedTrackResult {
  const {
    hub,
    templateIndex,
    activityType,
    targetDistanceKm,
    startedAt,
    includeHeartRate,
    includePower,
    includeCadence,
    privacyZones = [],
    applyZonesToPublic = false,
    rand,
  } = params;

  const tpl =
    hub.routeTemplates[(templateIndex ?? Math.floor(rand() * hub.routeTemplates.length)) % hub.routeTemplates.length];

  // Build ordered waypoint list (out-and-back returns cleanly along corridor with slight trail offset)
  const baseWaypoints = [...tpl.waypoints];
  if (!tpl.isLoop) {
    const reversed = baseWaypoints
      .slice(0, -1)
      .reverse()
      .map(([lat, lng, relEle]): [number, number, number] => [
        lat + 0.00018,
        lng - 0.00018,
        relEle,
      ]);
    baseWaypoints.push(...reversed);
  }

  // Smooth spline interpolation along land waypoints
  const denseCoords: Array<{ lat: number; lng: number; relEle: number }> = [];
  const subDivisions = Math.max(8, Math.min(18, Math.round(110 / Math.max(1, baseWaypoints.length - 1))));

  for (let i = 0; i < baseWaypoints.length - 1; i += 1) {
    const p0 = baseWaypoints[Math.max(0, i - 1)];
    const p1 = baseWaypoints[i];
    const p2 = baseWaypoints[i + 1];
    const p3 = baseWaypoints[Math.min(baseWaypoints.length - 1, i + 2)];

    for (let s = 0; s < subDivisions; s += 1) {
      if (i > 0 && s === 0) continue;
      const t = s / subDivisions;
      const lat = catmullRom(p0[0], p1[0], p2[0], p3[0], t);
      const lng = catmullRom(p0[1], p1[1], p2[1], p3[1], t);
      const relEle = Math.max(0, catmullRom(p0[2], p1[2], p2[2], p3[2], t));
      denseCoords.push({ lat, lng, relEle });
    }
  }
  const lastWp = baseWaypoints[baseWaypoints.length - 1];
  denseCoords.push({ lat: lastWp[0], lng: lastWp[1], relEle: lastWp[2] });

  // Measure template distance so we can scale or repeat laps cleanly if targetDistanceKm is longer
  let templateDistM = 0;
  for (let i = 1; i < denseCoords.length; i += 1) {
    templateDistM += haversineDistanceMetres(
      denseCoords[i - 1].lat,
      denseCoords[i - 1].lng,
      denseCoords[i].lat,
      denseCoords[i].lng,
    );
  }

  // If cycling route is significantly longer than template, gracefully add a second lap or subtle corridor extension
  const finalCoords = [...denseCoords];
  if (templateDistM > 500 && targetDistanceKm * 1000 > templateDistM * 1.65) {
    const extraLaps = Math.min(2, Math.floor((targetDistanceKm * 1000) / templateDistM) - 1);
    for (let lap = 0; lap < extraLaps; lap += 1) {
      for (let i = 1; i < denseCoords.length; i += 1) {
        finalCoords.push({
          lat: denseCoords[i].lat + (lap + 1) * 0.00012,
          lng: denseCoords[i].lng - (lap + 1) * 0.00012,
          relEle: denseCoords[i].relEle,
        });
      }
    }
  }

  const baseSpeedMpsMap: Record<ActivityType, number> = {
    running: 3.15 + rand() * 0.6,
    road_cycling: 7.4 + rand() * 1.7,
    gravel_cycling: 5.9 + rand() * 1.2,
    mountain_biking: 4.5 + rand() * 1.0,
    hiking: 1.35 + rand() * 0.3,
    walking: 1.48 + rand() * 0.22,
    swimming: 0.95 + rand() * 0.2,
    indoor_cycling: 7.5 + rand() * 1.4,
    other: 2.8 + rand() * 0.7,
  };
  const baseSpeedMps = baseSpeedMpsMap[activityType];

  const baseHr =
    activityType === 'running'
      ? 148 + rand() * 14
      : activityType === 'road_cycling' || activityType === 'gravel_cycling'
        ? 141 + rand() * 15
        : activityType === 'hiking'
          ? 121 + rand() * 13
          : 112 + rand() * 12;

  const basePower =
    activityType === 'road_cycling'
      ? 200 + rand() * 52
      : activityType === 'gravel_cycling'
        ? 182 + rand() * 44
        : activityType === 'mountain_biking'
          ? 168 + rand() * 40
          : 0;

  const baseCadence =
    activityType === 'running'
      ? 169 + rand() * 9
      : activityType === 'road_cycling' || activityType === 'gravel_cycling'
        ? 83 + rand() * 9
        : activityType === 'mountain_biking'
          ? 74 + rand() * 8
          : 0;

  const rawGpsTrack: GPSPoint[] = [];
  let currentTimeMs = startedAt;
  let hrSum = 0;
  let powerSum = 0;
  let cadenceSum = 0;

  for (let i = 0; i < finalCoords.length; i += 1) {
    const t = i / Math.max(1, finalCoords.length - 1);
    const microRipple = (rand() - 0.5) * 1.2;
    const ele = Number(Math.max(4, hub.baseElevationM + finalCoords[i].relEle + microRipple).toFixed(1));

    let effortDelta = 0;
    if (i > 0) {
      const prev = rawGpsTrack[i - 1];
      const segDist = haversineDistanceMetres(
        prev.lat,
        prev.lng,
        finalCoords[i].lat,
        finalCoords[i].lng,
      );
      const dEle = ele - (prev.ele ?? ele);
      const grade = segDist > 1 ? dEle / segDist : 0;
      effortDelta = Math.max(-0.22, Math.min(0.32, grade * 3.0));

      const speedFactor = Math.max(0.58, Math.min(1.38, 1 - grade * 4.0 + (rand() - 0.5) * 0.08));
      const segSpeed = Math.max(0.75, baseSpeedMps * speedFactor);
      const dtSec = Math.max(1, segDist / segSpeed);

      const pauseSec =
        i === Math.floor(finalCoords.length * 0.5) && rand() > 0.55 ? 40 + rand() * 65 : 0;
      currentTimeMs += Math.round((dtSec + pauseSec) * 1000);
    }

    const point: GPSPoint = {
      lat: Number(finalCoords[i].lat.toFixed(6)),
      lng: Number(finalCoords[i].lng.toFixed(6)),
      ele,
      time: currentTimeMs,
    };

    if (includeHeartRate) {
      const warmup = Math.min(1, t * 8);
      const hr = Math.round(
        Math.max(95, Math.min(192, baseHr * (0.9 + 0.1 * warmup) + effortDelta * 32 + (rand() - 0.5) * 4)),
      );
      point.hr = hr;
      hrSum += hr;
    }

    if (includePower && basePower > 0) {
      const power = Math.round(
        Math.max(95, Math.min(410, basePower * (1 + effortDelta * 0.85) + (rand() - 0.5) * 20)),
      );
      point.power = power;
      powerSum += power;
    }

    if (includeCadence && baseCadence > 0) {
      const cadence = Math.round(
        Math.max(60, Math.min(194, baseCadence + effortDelta * -7 + (rand() - 0.5) * 4)),
      );
      point.cadence = cadence;
      cadenceSum += cadence;
    }

    rawGpsTrack.push(point);
  }

  const distanceMetres = Math.round(calculateTrackDistanceMetres(rawGpsTrack));
  const movingTimeSec = calculateMovingTimeSec(rawGpsTrack, 0.5);
  const elapsedTimeSec = Math.max(movingTimeSec, calculateElapsedTimeSec(rawGpsTrack));
  const elevationGainMetres = calculateElevationGainMetres(rawGpsTrack, 3.5);
  const { avgSpeedMps, maxSpeedMps } = calculateSpeedStats(rawGpsTrack);

  let publicRoutePoints: Array<[number, number]>;
  let maskedPointCount = 0;
  let privacyZoneApplied = false;

  if (applyZonesToPublic && privacyZones.length > 0) {
    const masked = applyPrivacyZones(rawGpsTrack, privacyZones, 96);
    publicRoutePoints = masked.publicRoutePoints;
    maskedPointCount = masked.maskedPointCount;
    privacyZoneApplied = masked.privacyZoneApplied;
  } else {
    publicRoutePoints = simplifyRouteToPublicPolyline(rawGpsTrack, 96, false);
  }

  return {
    rawGpsTrack,
    publicRoutePoints,
    maskedPointCount,
    privacyZoneApplied,
    distanceMetres,
    movingTimeSec,
    elapsedTimeSec,
    elevationGainMetres,
    avgSpeedMps,
    maxSpeedMps,
    avgHeartRateBpm: includeHeartRate ? Math.round(hrSum / rawGpsTrack.length) : undefined,
    avgPowerWatts: includePower && basePower > 0 ? Math.round(powerSum / rawGpsTrack.length) : undefined,
    avgCadenceRpm:
      includeCadence && baseCadence > 0 ? Math.round(cadenceSum / rawGpsTrack.length) : undefined,
  };
}

/**
 * Joins a session tag and route name while deduplicating overlapping words
 * (prevents bugs like "Ben Lomond Saddle Saddle Ascent").
 */
export function composeCleanActivityTitle(
  sessionPrefix: string,
  routeName: string,
  usedTitles: Set<string>,
): string {
  const prefixWords = sessionPrefix.trim().split(/\s+/).filter(Boolean);
  const routeWords = routeName.trim().split(/\s+/).filter(Boolean);
  const lowerRouteSet = new Set(routeWords.map((w) => w.toLowerCase()));

  const nonDuplicatePrefix = prefixWords.filter((w) => !lowerRouteSet.has(w.toLowerCase()));
  let candidate =
    nonDuplicatePrefix.length > 0
      ? `${nonDuplicatePrefix.join(' ')} — ${routeWords.join(' ')}`
      : routeWords.join(' ');

  if (!usedTitles.has(candidate.toLowerCase())) {
    usedTitles.add(candidate.toLowerCase());
    return candidate;
  }

  const qualifiers = ['Early', 'Sunset', 'Midweek', 'Weekend', 'Progression', 'Aerobic', 'Tempo'];
  for (const q of qualifiers) {
    if (!candidate.toLowerCase().includes(q.toLowerCase())) {
      const next = `${q} ${candidate}`;
      if (!usedTitles.has(next.toLowerCase())) {
        usedTitles.add(next.toLowerCase());
        return next;
      }
    }
  }

  let counter = 2;
  while (usedTitles.has(`${candidate} #${counter}`.toLowerCase())) {
    counter += 1;
  }
  candidate = `${candidate} #${counter}`;
  usedTitles.add(candidate.toLowerCase());
  return candidate;
}

const SESSION_PREFIXES: readonly string[] = [
  'Dawn Tempo',
  'Morning Base',
  'Threshold Efforts',
  'Quiet Ridge Recon',
  'Lunchtime Leg-Stretcher',
  'Evening Progression',
  'Weekend Endurance',
  'Hill Repeats',
  'Steady Aerobic',
  'Brisk Valley Outing',
  'Club Chain Gang',
  'Gravel Explorer',
  'Singletrack Flow',
  'Twilight Recovery',
  'Long Climb Session',
  'Summit Push',
  'Backroad Circuit',
  'Early Bird',
  'Negative Split',
  'Active Recovery',
  'Highland Cadence',
  'Foothills Progression',
  'Golden Hour',
  'Sunday Long Effort',
];

const VARIED_DESCRIPTIONS: readonly string[] = [
  'Crisp air from the trailhead and steady rhythm on the climb. Legs felt surprisingly fresh on the descent back into town.',
  'Kept the effort strictly aerobic on the early hills, then opened up along the final flat kilometres.',
  'Soft underfoot after overnight rain, but clear views across the ridge made every metre worthwhile.',
  'Early start to beat the traffic. Smooth cadence over the main climb and a brisk tailwind home.',
  'Steady tempo effort with a quick coffee stop halfway. Great conditions across the high road.',
  'Focused on controlled threshold blocks on the gradients and relaxed spinning on the valley lanes.',
  'Linked up quiet forestry tracks and hard-packed fire roads. 42 mm tyres handled the loose corners well.',
  'Dusty ridge tracks with a punchy middle climb. Zero cars for nearly the entire route.',
  'Mixed tarmac connectors and rolling doubletrack through the hills. Brilliant morning out.',
  'Tacky hero dirt through the trees after yesterday’s showers. Flowy switchbacks all the way down.',
  'Long fire-road grind to earn a rocky technical descent. Suspension felt dialled today.',
  'Unrushed pace up to the viewpoint with tea from the flask at the summit cairn. Quiet trails all morning.',
  'Clear skies and wide valley views. Took the steeper ridge line up and looped gently back through the woods.',
  'Easy active recovery outing along the water to loosen up after yesterday’s session.',
  'Brisk evening outing to clear the head and catch the last light over the hills.',
  'Dialled in negative splits across the final 3 kilometres — breathing stayed calm throughout.',
  'Tested a lighter pack setup ahead of next month’s mountain day. Felt nimble on the steeper pitches.',
  'Wind picked up along the exposed stretch near the top, so tucked in and held steady power.',
  'Cool valley mist cleared just as the sun hit the upper trail. One of the best mornings this season.',
  'Kept heart rate capped in Zone 2 for the whole ride — patience paid off on the final rise.',
  'Met a couple of local club riders at the junction and shared turns along the riverside section.',
  'Steady hike-a-bike over the rocky crest followed by fast gravel all the way back to the valley floor.',
  'Focused on smooth cornering and high cadence rather than chasing top speed today.',
  'Wrapped up the training block with an enjoyable loop through the trees. Ready for a rest day tomorrow.',
];

const COMMENT_TEMPLATES = [
  'Cracking effort on that climb — those views must have been worth it.',
  'Lovely pacing across the second half! Need to ride that route next weekend.',
  'Conditions looked spot on today. Solid elevation gain too.',
  'Great consistency this week, keep it rolling.',
  'That middle section always bites harder than the profile suggests!',
  'Super clean split times — well done.',
  'Brilliant route choice, adding this one to my autumn list.',
];

/**
 * Generates a fresh randomised demonstration dataset anchored to a randomly chosen international hub.
 */
export function generateRandomisedDemoDataset(options?: {
  excludeHubId?: string;
  seedValue?: number;
  nowMs?: number;
}): SeededDemoDataset {
  const seedValue = options?.seedValue ?? Math.floor(Date.now() ^ (Math.random() * 0xffffffff));
  const rand = createPrng(seedValue);
  const nowMs = options?.nowMs ?? Date.now();

  const candidateHubs = INTERNATIONAL_OUTDOOR_HUBS.filter((h) => h.id !== options?.excludeHubId);
  const primaryHub = candidateHubs[Math.floor(rand() * candidateHubs.length)];

  const otherHubs = INTERNATIONAL_OUTDOOR_HUBS.filter((h) => h.id !== primaryHub.id);
  const shuffledOthers = [...otherHubs].sort(() => rand() - 0.5);
  const peerHubs = [
    primaryHub,
    primaryHub,
    primaryHub,
    primaryHub,
    shuffledOthers[0],
    shuffledOthers[1],
    primaryHub,
  ];

  const localDemoId = `local-demo-${Math.floor(100000 + rand() * 899999)}`;
  const demoRecordHashes: string[] = [];

  // 1. Create 8 athlete profiles
  const profiles: Array<HolochainRecord<AthleteProfileEntry>> = [];
  const athleteAgents: AgentPubKeyB64[] = [];
  const athleteHubs: OutdoorHub[] = [];

  ATHLETE_SPECS.forEach((spec, idx) => {
    const agentKey = createDemoAgentKey(spec.slug, rand);
    athleteAgents.push(agentKey);
    const assignedHub = idx === 0 ? primaryHub : peerHubs[idx - 1];
    athleteHubs.push(assignedHub);

    const actionHash = createDemoActionHash(rand);
    demoRecordHashes.push(actionHash);

    profiles.push({
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(rand),
        author: agentKey,
        createdAt: nowMs - (45 - idx * 3) * 86_400_000,
      },
      entry: {
        displayName: spec.displayName,
        bio: spec.bio,
        location: `${assignedHub.name}, ${assignedHub.country}`,
        favouriteSports: [...spec.favouriteSports],
        unitPreference: 'metric',
        weeklyDistanceGoalKm: spec.weeklyDistanceGoalKm,
        weeklyGoalsBySport: {
          runningKm: idx === 0 ? 30 : 35,
          cyclingKm: idx === 0 ? 80 : 120,
          hikingWalkingKm: idx === 0 ? 20 : 25,
        },
      },
    });
  });

  const currentAgent = athleteAgents[0];

  // 2. Seed 1 default Home Privacy Zone at the primary hub's first route trailhead
  const homeStart = primaryHub.routeTemplates[0].waypoints[0];
  const privacyZones: PrivacyZone[] = [
    createPrivacyZone({
      id: `pz_home_${primaryHub.id}`,
      label: 'Home Trailhead',
      trueLat: homeStart[0],
      trueLng: homeStart[1],
      radiusMetres: 450,
      enabled: true,
      rand,
    }),
  ];

  // 3. Follows
  const follows: FollowLink[] = [];
  for (let i = 1; i <= 5; i += 1) {
    follows.push({
      follower: currentAgent,
      following: athleteAgents[i],
      createdAt: nowMs - (20 - i) * 86_400_000,
    });
  }
  follows.push({
    follower: athleteAgents[1],
    following: currentAgent,
    createdAt: nowMs - 14 * 86_400_000,
  });
  follows.push({
    follower: athleteAgents[2],
    following: currentAgent,
    createdAt: nowMs - 11 * 86_400_000,
  });

  // 4. Create 4 dynamic clubs
  const clubTemplates = [
    {
      name: `${primaryHub.name.split('&')[0].trim()} Gravel Collective`,
      description: `Mixed-surface riders linking forest lanes, passes, and backroads around ${primaryHub.region}.`,
      location: `${primaryHub.name}, ${primaryHub.country}`,
      sport: 'gravel_cycling' as ActivityType,
      memberCount: 64 + Math.floor(rand() * 90),
      dnaRoleName: 'trailmesh_club_gravel',
      networkSeed: `tm-${primaryHub.id}-gravel-v1`,
    },
    {
      name: `${primaryHub.region} Trail Runners`,
      description: `Early-morning trail sessions and weekend ridge loops across ${primaryHub.terrainStyle.toLowerCase()}.`,
      location: `${primaryHub.name}, ${primaryHub.country}`,
      sport: 'running' as ActivityType,
      memberCount: 92 + Math.floor(rand() * 140),
      dnaRoleName: 'trailmesh_club_trail',
      networkSeed: `tm-${primaryHub.id}-trail-v1`,
    },
    {
      name: `${primaryHub.landmarkNames[0]} Road Velo`,
      description: `No-drop Saturday chain gangs and midweek hill-climb sessions starting from ${primaryHub.name}.`,
      location: `${primaryHub.name}, ${primaryHub.country}`,
      sport: 'road_cycling' as ActivityType,
      memberCount: 48 + Math.floor(rand() * 85),
      dnaRoleName: 'trailmesh_club_road',
      networkSeed: `tm-${primaryHub.id}-road-v1`,
    },
    {
      name: `${primaryHub.region} Mountain Hiking Crew`,
      description: `Year-round valley walks, summit ridges, and map-and-compass day outings.`,
      location: `${primaryHub.name}, ${primaryHub.country}`,
      sport: 'hiking' as ActivityType,
      memberCount: 73 + Math.floor(rand() * 110),
      dnaRoleName: 'trailmesh_club_hiking',
      networkSeed: `tm-${primaryHub.id}-hiking-v1`,
    },
  ];

  const clubs: Array<HolochainRecord<ClubEntry>> = clubTemplates.map((club, idx) => {
    const actionHash = createDemoActionHash(rand);
    demoRecordHashes.push(actionHash);
    return {
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(rand),
        author: athleteAgents[idx % athleteAgents.length],
        createdAt: nowMs - (40 - idx * 5) * 86_400_000,
      },
      entry: club,
    };
  });

  // 5. Create 24 distinct activities across the past 5 weeks
  const activities: Array<HolochainRecord<ActivityEntry>> = [];
  const privateDataByHash: Record<string, PrivateActivityData> = {};
  const usedTitles = new Set<string>();

  interface ActivityPlan {
    athleteIdx: number;
    daysAgo: number;
    hoursOffset: number;
    sport: ActivityType;
    targetKm: number;
    visibility: ActivityVisibility;
    templateIndex: number;
    includePower?: boolean;
  }

  const todayDay = new Date(nowMs).getDay();
  const daysSinceMonday = todayDay === 0 ? 6 : todayDay - 1;

  const plans: ActivityPlan[] = [
    { athleteIdx: 0, daysAgo: 0, hoursOffset: 3, sport: 'running', targetKm: 10.5, visibility: 'public', templateIndex: 0 },
    { athleteIdx: 0, daysAgo: Math.min(daysSinceMonday, 1), hoursOffset: 10, sport: 'gravel_cycling', targetKm: 24.5, visibility: 'followers', templateIndex: 1, includePower: true },
    { athleteIdx: 0, daysAgo: Math.min(daysSinceMonday, 2), hoursOffset: 6, sport: 'hiking', targetKm: 8.4, visibility: 'private', templateIndex: 2 },
    { athleteIdx: 1, daysAgo: 0, hoursOffset: 5, sport: 'road_cycling', targetKm: 42.0, visibility: 'public', templateIndex: 1, includePower: true },
    { athleteIdx: 2, daysAgo: 1, hoursOffset: 2, sport: 'running', targetKm: 13.8, visibility: 'public', templateIndex: 2 },
    { athleteIdx: 3, daysAgo: 1, hoursOffset: 9, sport: 'mountain_biking', targetKm: 22.5, visibility: 'followers', templateIndex: 0, includePower: true },
    { athleteIdx: 4, daysAgo: 2, hoursOffset: 4, sport: 'running', targetKm: 15.2, visibility: 'public', templateIndex: 1 },
    { athleteIdx: 5, daysAgo: 3, hoursOffset: 7, sport: 'gravel_cycling', targetKm: 36.0, visibility: 'club', templateIndex: 2, includePower: true },
    { athleteIdx: 0, daysAgo: Math.max(daysSinceMonday + 2, 7), hoursOffset: 3, sport: 'road_cycling', targetKm: 38.0, visibility: 'public', templateIndex: 1, includePower: true },
    { athleteIdx: 6, daysAgo: 6, hoursOffset: 8, sport: 'hiking', targetKm: 12.2, visibility: 'public', templateIndex: 2 },
    { athleteIdx: 7, daysAgo: 7, hoursOffset: 5, sport: 'road_cycling', targetKm: 34.5, visibility: 'public', templateIndex: 0, includePower: true },
    { athleteIdx: 0, daysAgo: 9, hoursOffset: 4, sport: 'running', targetKm: 12.5, visibility: 'followers', templateIndex: 0 },
    { athleteIdx: 1, daysAgo: 10, hoursOffset: 6, sport: 'gravel_cycling', targetKm: 41.0, visibility: 'public', templateIndex: 2, includePower: true },
    { athleteIdx: 2, daysAgo: 12, hoursOffset: 3, sport: 'hiking', targetKm: 14.4, visibility: 'public', templateIndex: 1 },
    { athleteIdx: 0, daysAgo: 14, hoursOffset: 5, sport: 'gravel_cycling', targetKm: 32.8, visibility: 'club', templateIndex: 1, includePower: true },
    { athleteIdx: 3, daysAgo: 16, hoursOffset: 8, sport: 'mountain_biking', targetKm: 24.0, visibility: 'public', templateIndex: 2 },
    { athleteIdx: 4, daysAgo: 18, hoursOffset: 4, sport: 'running', targetKm: 18.1, visibility: 'public', templateIndex: 0 },
    { athleteIdx: 0, daysAgo: 20, hoursOffset: 6, sport: 'running', targetKm: 9.8, visibility: 'public', templateIndex: 2 },
    { athleteIdx: 5, daysAgo: 22, hoursOffset: 7, sport: 'gravel_cycling', targetKm: 48.5, visibility: 'public', templateIndex: 1, includePower: true },
    { athleteIdx: 6, daysAgo: 24, hoursOffset: 5, sport: 'walking', targetKm: 7.4, visibility: 'public', templateIndex: 0 },
    { athleteIdx: 7, daysAgo: 26, hoursOffset: 3, sport: 'running', targetKm: 10.6, visibility: 'public', templateIndex: 1 },
    { athleteIdx: 0, daysAgo: 28, hoursOffset: 9, sport: 'hiking', targetKm: 11.9, visibility: 'followers', templateIndex: 2 },
    { athleteIdx: 1, daysAgo: 31, hoursOffset: 4, sport: 'road_cycling', targetKm: 52.0, visibility: 'public', templateIndex: 0, includePower: true },
    { athleteIdx: 2, daysAgo: 34, hoursOffset: 6, sport: 'running', targetKm: 13.0, visibility: 'public', templateIndex: 1 },
  ];

  plans.forEach((plan, idx) => {
    const athleteSpec = ATHLETE_SPECS[plan.athleteIdx];
    const athleteAgent = athleteAgents[plan.athleteIdx];
    const hub = athleteHubs[plan.athleteIdx];
    const startedAt = nowMs - plan.daysAgo * 86_400_000 - plan.hoursOffset * 3_600_000;
    const isCycling =
      plan.sport === 'road_cycling' ||
      plan.sport === 'gravel_cycling' ||
      plan.sport === 'mountain_biking';
    const includeHeartRate = plan.sport !== 'walking' || rand() > 0.5;
    const includePower = Boolean(plan.includePower || (isCycling && rand() > 0.35));
    const includeCadence = isCycling || plan.sport === 'running';
    const applyZones = plan.athleteIdx === 0 && plan.visibility !== 'private';

    const track = generateSyntheticTrack({
      hub,
      templateIndex: plan.templateIndex,
      activityType: plan.sport,
      targetDistanceKm: plan.targetKm,
      startedAt,
      includeHeartRate,
      includePower,
      includeCadence,
      privacyZones: applyZones ? privacyZones : [],
      applyZonesToPublic: applyZones,
      rand,
    });

    const routeName = hub.routeTemplates[plan.templateIndex % hub.routeTemplates.length].name;
    const title = composeCleanActivityTitle(
      SESSION_PREFIXES[idx % SESSION_PREFIXES.length],
      routeName,
      usedTitles,
    );
    const description = VARIED_DESCRIPTIONS[idx % VARIED_DESCRIPTIONS.length];
    const sourceDevice = isCycling ? athleteSpec.cyclingDevice : athleteSpec.primaryDevice;

    const actionHash = createDemoActionHash(rand);
    demoRecordHashes.push(actionHash);

    const matchingClub =
      plan.visibility === 'club'
        ? clubs.find((c) => c.entry.sport === plan.sport)?.meta.originalActionHash ??
          clubs[0].meta.originalActionHash
        : undefined;

    const activityRecord: HolochainRecord<ActivityEntry> = {
      meta: {
        originalActionHash: actionHash,
        actionHash,
        entryHash: createDemoEntryHash(rand),
        author: athleteAgent,
        createdAt: startedAt + track.elapsedTimeSec * 1000 + 300_000,
      },
      entry: {
        title,
        description,
        activityType: plan.sport,
        startedAt,
        distanceMetres: track.distanceMetres,
        movingTimeSec: track.movingTimeSec,
        elapsedTimeSec: track.elapsedTimeSec,
        elevationGainMetres: track.elevationGainMetres,
        avgSpeedMps: track.avgSpeedMps,
        maxSpeedMps: track.maxSpeedMps,
        avgHeartRateBpm: track.avgHeartRateBpm,
        avgPowerWatts: track.avgPowerWatts,
        avgCadenceRpm: track.avgCadenceRpm,
        visibility: plan.visibility,
        clubId: matchingClub,
        publicRoutePoints: track.publicRoutePoints,
        elevationProfile: computeElevationSparkline(track.rawGpsTrack, 24),
        syncState: plan.visibility === 'private' ? 'local_private' : 'published_dht',
        sourceDevice,
      },
    };

    activities.push(activityRecord);

    const fileExt = isCycling ? 'fit' : 'gpx';
    privateDataByHash[actionHash] = {
      rawGpsTrack: track.rawGpsTrack,
      originalFileName: `${hub.id}_${plan.sport}_${idx + 1}.${fileExt}`,
      originalFileFormat: fileExt.toUpperCase(),
      privacyZoneApplied: track.maskedPointCount > 0,
      maskedPointCount: track.maskedPointCount,
    };
  });

  activities.sort((a, b) => b.entry.startedAt - a.entry.startedAt);

  // 6. Kudos & Comments
  const kudos: KudosLink[] = [];
  const comments: CommentRecord[] = [];

  activities.forEach((act, idx) => {
    if (act.entry.visibility === 'private') return;

    const numKudos = 1 + Math.floor(rand() * 5);
    const chosenGivers = new Set<string>();
    for (let k = 0; k < numKudos; k += 1) {
      const giverIdx = Math.floor(rand() * athleteAgents.length);
      const giver = athleteAgents[giverIdx];
      if (giver === act.meta.author || chosenGivers.has(giver)) continue;
      if (giver === currentAgent && idx < 2) continue;
      chosenGivers.add(giver);
      kudos.push({
        actionHash: createDemoActionHash(rand),
        activityHash: act.meta.originalActionHash,
        author: giver,
        createdAt: act.meta.createdAt + (k + 1) * 900_000,
      });
    }

    if (idx < 10 && rand() > 0.3) {
      const commenterIdx = (idx + 1) % athleteAgents.length;
      const commenter =
        athleteAgents[commenterIdx] === act.meta.author
          ? athleteAgents[(commenterIdx + 1) % athleteAgents.length]
          : athleteAgents[commenterIdx];
      const commentHash = createDemoActionHash(rand);
      demoRecordHashes.push(commentHash);
      comments.push({
        meta: {
          originalActionHash: commentHash,
          actionHash: commentHash,
          entryHash: createDemoEntryHash(rand),
          author: commenter,
          createdAt: act.meta.createdAt + 2_400_000,
        },
        entry: {
          activityHash: act.meta.originalActionHash,
          body: COMMENT_TEMPLATES[idx % COMMENT_TEMPLATES.length],
        },
      });
    }
  });

  return {
    localDemoId,
    currentAgent,
    activeHub: {
      id: primaryHub.id,
      name: primaryHub.name,
      region: primaryHub.region,
      country: primaryHub.country,
      terrainStyle: primaryHub.terrainStyle,
      lat: primaryHub.lat,
      lng: primaryHub.lng,
      baseElevationM: primaryHub.baseElevationM,
    },
    profiles,
    activities,
    privateDataByHash,
    privacyZones,
    kudos,
    comments,
    follows,
    clubs,
    demoRecordHashes,
  };
}
