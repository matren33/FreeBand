import { isCover } from '../model/validate';

const SIDE = 640;
const MAX_FILE = 40 * 1024 * 1024;

/** Réduit une image choisie par la personne : carré centré, assez léger pour voyager avec le projet. */
export async function coverFromFile(file: File): Promise<string> {
  if (file.size > MAX_FILE) throw new Error('Image trop lourde : 40 Mo au plus.');
  const image = await createImageBitmap(file).catch(() => { throw new Error(`${file.name} : ce navigateur ne sait pas lire cette image. Essayez en JPEG ou en PNG.`); });
  try {
    const crop = Math.min(image.width, image.height), side = Math.min(SIDE, crop);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = side;
    const c = canvas.getContext('2d')!;
    // Le JPEG n'a pas de transparence : le fond devient celui des cartes.
    c.fillStyle = '#282828';
    c.fillRect(0, 0, side, side);
    c.imageSmoothingQuality = 'high';
    c.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, side, side);
    for (const quality of [0.86, 0.75, 0.6, 0.45, 0.3, 0.15]) {
      const url = canvas.toDataURL('image/jpeg', quality);
      if (isCover(url)) return url;
    }
    throw new Error('Image impossible à réduire. Essayez-en une autre.');
  } finally { image.close(); }
}
