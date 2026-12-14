'use client';

import type { ReactNode } from 'react';

/** Botão de envio que pede confirmação antes (evita toque sem querer no celular). */
export function ConfirmSubmit({ message, className, children }: { message: string; className?: string; children: ReactNode }) {
  return (
    <button className={className} type="submit" onClick={(e) => { if (!window.confirm(message)) e.preventDefault(); }}>
      {children}
    </button>
  );
}
