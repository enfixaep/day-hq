import React from 'react';
import { LessonBlock } from '../types';
import { BottomSheet } from './BottomSheet';
import { EventInspector } from './EventInspector';

interface EventSheetProps {
  event: LessonBlock | null;
  hasCloudConfig?: boolean;
  onClose: () => void;
  onUpdate: (
    eventId: string,
    patch: Partial<Pick<LessonBlock, 'title' | 'date' | 'startTime' | 'endTime' | 'location'>>
  ) => void;
  onDelete: (eventId: string) => void;
}

export const EventSheet: React.FC<EventSheetProps> = ({
  event,
  hasCloudConfig = false,
  onClose,
  onUpdate,
  onDelete,
}) => {
  if (!event) return null;

  return (
    <BottomSheet
      open={Boolean(event)}
      onClose={onClose}
      title={event.source === 'manual' ? 'Событие расписания' : 'Внешнее событие'}
      allowExpand
    >
      <EventInspector
        event={event}
        hasCloudConfig={hasCloudConfig}
        showInlineClose={false}
        onClose={onClose}
        onUpdate={onUpdate}
        onDelete={onDelete}
      />
    </BottomSheet>
  );
};
