import React from 'react';
import { TaskTag } from '../types';
import { BottomSheet } from './BottomSheet';
import { QuickCaptureDraft, QuickCaptureForm } from './QuickCaptureForm';

interface QuickCaptureSheetProps {
  open: boolean;
  draft: QuickCaptureDraft;
  hasCloudConfig: boolean;
  defaultDate?: string;
  onChangeDraft: (patch: Partial<QuickCaptureDraft>) => void;
  onClose: () => void;
  onQuickAdd: (text: string, autoPlace: boolean, tag: TaskTag) => void;
  onAddTaskAtSlot: (payload: {
    title: string;
    tag: TaskTag;
    date: string;
    startTime: string;
    endTime: string;
  }) => void;
  onSubmitCapture?: (draft: QuickCaptureDraft, defaultDate?: string) => { ok: boolean; error?: string };
}

export const QuickCaptureSheet: React.FC<QuickCaptureSheetProps> = ({
  open,
  draft,
  hasCloudConfig,
  defaultDate,
  onChangeDraft,
  onClose,
  onQuickAdd,
  onAddTaskAtSlot,
  onSubmitCapture,
}) => {
  return (
    <BottomSheet open={open} onClose={onClose} title="Новая запись" allowExpand>
      <QuickCaptureForm
        draft={draft}
        onChangeDraft={onChangeDraft}
        hasCloudConfig={hasCloudConfig}
        defaultDate={defaultDate}
        autoFocus={open}
        onQuickAdd={onQuickAdd}
        onAddTaskAtSlot={onAddTaskAtSlot}
        onSubmitCapture={onSubmitCapture}
        onSubmitted={onClose}
        onCancel={onClose}
      />
    </BottomSheet>
  );
};
