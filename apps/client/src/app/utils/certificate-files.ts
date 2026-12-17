import { certificatePem, toBase64 } from './certificate-validator';

/**
 * The certificate in a file as PEM: a PEM file as it is, a DER file
 * (.der, .cer, .crt) wrapped in a PEM block.
 */
export async function readCertificateFile(file: File): Promise<string> {
  const content = await file.arrayBuffer();
  const text = new TextDecoder().decode(content).trim();
  if (text.includes('-----BEGIN CERTIFICATE-----')) return text;
  return certificatePem(toBase64(new Uint8Array(content)));
}

/** The certificates of the selected files as one PEM chain, in the order of the files. */
export async function readCertificateFiles(files: Iterable<File>): Promise<string> {
  const certificates = await Promise.all(Array.from(files, readCertificateFile));
  return certificates.join('\n');
}
