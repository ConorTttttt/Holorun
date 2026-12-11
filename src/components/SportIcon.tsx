import {
  Activity,
  Bike,
  Compass,
  Footprints,
  Mountain,
  Waves,
  Zap,
} from 'lucide-react';
import type { ActivityType } from '../domain/types';

interface SportIconProps {
  type: ActivityType;
  className?: string;
}

export function SportIcon({ type, className = 'h-4 w-4' }: SportIconProps) {
  switch (type) {
    case 'running':
      return <Footprints className={className} aria-hidden="true" />;
    case 'road_cycling':
    case 'gravel_cycling':
    case 'mountain_biking':
      return <Bike className={className} aria-hidden="true" />;
    case 'indoor_cycling':
      return <Zap className={className} aria-hidden="true" />;
    case 'hiking':
      return <Mountain className={className} aria-hidden="true" />;
    case 'walking':
      return <Compass className={className} aria-hidden="true" />;
    case 'swimming':
      return <Waves className={className} aria-hidden="true" />;
    case 'other':
      return <Activity className={className} aria-hidden="true" />;
  }
}
