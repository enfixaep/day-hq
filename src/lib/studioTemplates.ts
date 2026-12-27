import { DeadlineSize } from '../types';

export type StudioTemplateKey = 'submission' | 'model' | 'preflight';

export interface StudioDeadlineTemplate {
  key: StudioTemplateKey;
  label: string;
  size: DeadlineSize;
  subtasks: string[];
}

export const STUDIO_DEADLINE_TEMPLATES: Record<StudioTemplateKey, StudioDeadlineTemplate> = {
  submission: {
    key: 'submission',
    label: 'Курсовой / Подача',
    size: 'L',
    subtasks: [
      'Концепция, схема зонирования и пропорции',
      'Чистовые планы М 1:100 в AutoCAD / Revit',
      'Разрезы и фасады с отметками',
      '3D-рендеры и сценарии освещения',
      'Вёрстка планшета / альбома в Illustrator',
      'Pre-flight проверка и тестовая печать',
    ],
  },
  model: {
    key: 'model',
    label: 'Макет',
    size: 'M',
    subtasks: [
      'Подготовить развёртки и размеры деталей',
      'Закупить ватман / картон / клей',
      'Нарезка и сборка макета',
      'Фотофиксация при мягком свете для портфолио',
    ],
  },
  preflight: {
    key: 'preflight',
    label: 'Pre-flight печати',
    size: 'S',
    subtasks: [
      'Проверить иерархию толщин линий (разрез / контур / штриховка)',
      'Проверить масштабную линейку и стрелку севера на всех планах',
      'Проверить разрешение растров и рендеров (от 300 DPI)',
      'Проверить цветовой профиль (CMYK для печати, RGB для PDF)',
      'Экспортировать чертежи вектором в PDF и проверить штампы/текст',
    ],
  },
};
