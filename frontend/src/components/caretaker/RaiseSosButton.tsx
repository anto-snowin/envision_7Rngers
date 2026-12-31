'use client';

import { useState } from 'react';
import Button from '@/components/ui/Button';
import { TextArea } from '@/components/ui/Field';
import { SosIcon } from '@/components/ui/Icons';
import { Modal } from '@/components/ui/Modal';
import { patients as patientsApi } from '@/lib/endpoints';
import { useToast } from '@/providers/ToastProvider';

/**
 * Raise an SOS for a patient, from the caretaker's side.
 *
 * The patient's own button assumes the patient can press it, which is the
 * assumption this condition breaks: the phone may be in a pocket, the screen
 * locked, or the patient simply unable to act. A caretaker who has just taken a
 * worrying phone call, or who can see on the map that something is wrong, needs
 * the same critical, timestamped, positioned entry on the alert timeline.
 *
 * Unlike the patient's press-and-hold, this is a button and a confirmation
 * dialog. The hold gesture exists to survive a phone being pressed absently in
 * a pocket, which is not a hazard a dashboard has; a dialog is the clearer
 * guard here, and it also makes room for the note — what the caretaker knows
 * that the system cannot see.
 */
export function RaiseSosButton({
  patientId,
  patientName,
  className,
  size = 'sm',
  onRaised,
}: {
  patientId: string;
  patientName?: string;
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  onRaised?: () => void;
}) {
  const toast = useToast();

  const [isOpen, setIsOpen] = useState(false);
  const [note, setNote] = useState('');
  const [isSending, setIsSending] = useState(false);

  function close() {
    if (isSending) return;
    setIsOpen(false);
    setNote('');
  }

  async function handleConfirm() {
    setIsSending(true);
    try {
      await patientsApi.raiseSos(patientId, note.trim() || undefined);
      toast.alarm(
        'SOS raised',
        `It is on the alert timeline${patientName ? ` for ${patientName}` : ''}, with their last known position.`
      );
      setIsOpen(false);
      setNote('');
      onRaised?.();
    } catch (error) {
      toast.error(
        'Could not raise the SOS',
        error instanceof Error ? error.message : 'Check your connection and try again.'
      );
    } finally {
      // Always, so a failed attempt leaves a button they can press again rather
      // than a dead dialog.
      setIsSending(false);
    }
  }

  return (
    <>
      <Button
        variant="alarm"
        size={size}
        className={className}
        onClick={() => setIsOpen(true)}
        aria-label={
          patientName ? `Raise an SOS for ${patientName}` : 'Raise an SOS for this patient'
        }
      >
        <SosIcon className="h-4 w-4" />
        Raise SOS
      </Button>

      <Modal
        isOpen={isOpen}
        onClose={close}
        size="sm"
        title="Raise an SOS?"
        description={
          patientName
            ? `This records a critical alert for ${patientName}.`
            : 'This records a critical alert for this patient.'
        }
        closeOnBackdrop={!isSending}
        footer={
          <>
            <Button variant="ghost" onClick={close} disabled={isSending}>
              Cancel
            </Button>
            <Button variant="alarm" onClick={handleConfirm} isLoading={isSending}>
              Raise SOS
            </Button>
          </>
        }
      >
        <p className="text-sm leading-relaxed text-ink-300">
          Use this when you know something is wrong and the patient has not pressed SOS themselves.
          The alert carries their last known position — raising it does not ask their phone for a
          fresh one, and it does not notify the patient.
        </p>

        <div className="mt-4">
          <TextArea
            label="What is happening? (optional)"
            hint="Saved with the alert, so the timeline says why it was raised."
            rows={3}
            maxLength={200}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            disabled={isSending}
            placeholder="Neighbour called — not answering the door."
          />
        </div>
      </Modal>
    </>
  );
}
