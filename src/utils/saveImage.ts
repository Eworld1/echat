import { saveMediaToDevice, shareMediaFile } from './saveMedia';

/** Older names kept for the places that use them: both go through utils/saveMedia (no links, no browser tab). */
export async function saveImageToDevice(url: string, _filename?: string): Promise<void> {
  await saveMediaToDevice(url);
}

export async function shareImageFile(url: string, _filename?: string): Promise<void> {
  await shareMediaFile(url);
}
