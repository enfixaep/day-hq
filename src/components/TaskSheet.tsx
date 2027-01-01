import React from 'react';
import { ScheduledTask } from '../types';
import { FocusTimerController } from '../hooks/useFocusTimer';
import { BottomSheet } from './BottomSheet';
import { TaskEditor, TaskEditorDraft } from './TaskEditor';

interface TaskSheetProps {
  task: ScheduledTask | null;
  focusTimer: FocusTimerController;
  hasCloudConfig?: boolean;
  onClose: () => void;
  onUpdate: (taskId: string, patch: Partial<ScheduledTask>) => void;
  onToggleDone: (taskId: string) => void;
  onToggleStar: (taskId: string) => void;
  onDefer: (taskId: string, target: 'tomorrow' | 'inbox') => void;
  onDelete: (taskId: string) => void;
  onOpenFocusMode?: () => void;
  draftCacheRef?: React.MutableRefObject<Record<string, TaskEditorDraft>>;
}

export const TaskSheet: React.FC<TaskSheetProps> = ({
  task,
  focusTimer,
  hasCloudConfig = false,
  onClose,
  onUpdate,
  onToggleDone,
  onToggleStar,
  onDefer,
  onDelete,
  onOpenFocusMode,
  draftCacheRef,
}) => {
  if (!task) return null;

  return (
    <BottomSheet open={Boolean(task)} onClose={onClose} title="Детали задачи" allowExpand>
      <TaskEditor
        task={task}
        focusTimer={focusTimer}
        hasCloudConfig={hasCloudConfig}
        showInlineClose={false}
        onClose={onClose}
        onUpdate={onUpdate}
        onToggleDone={onToggleDone}
        onToggleStar={onToggleStar}
        onDefer={onDefer}
        onDelete={onDelete}
        onOpenFocusMode={onOpenFocusMode}
        draftCacheRef={draftCacheRef}
      />
    </BottomSheet>
  );
};
