import React from "react";

interface EliteLogoProps {
  className?: string;
  title?: string;
}

/**
 * Single-color vector mark for Elite Hospital.
 * Uses currentColor so it blends directly into flat surfaces without frames or halos.
 */
export function EliteLogo({ className = "w-7 h-7", title = "Elite Hospital" }: EliteLogoProps) {
  return (
    <svg
      viewBox="0 0 40 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label={title}
    >
      {/* Left sweeping curve */}
      <path
        d="M15.8 5.5C17.2 8.2 16.5 11.8 14.1 15.8C11.4 20.3 9.2 24.4 10.6 28.4C11.9 32.1 16.4 33.4 22.8 31.2C18.5 34.8 12.1 36.2 8.2 32.8C4.3 29.4 5.1 22.6 8.8 16.4C11.6 11.8 14.3 8.4 15.8 5.5Z"
        fill="currentColor"
      />
      {/* Top wing bar */}
      <path
        d="M18.4 14.2C24.2 12.5 30.2 8.9 34.8 3.8C34.2 7.2 33.2 9.4 31.6 11.2C27.2 14.8 22.4 16.9 16.8 18.2L18.4 14.2Z"
        fill="currentColor"
      />
      {/* Middle wing bar */}
      <path
        d="M16.1 20.2C22.4 18.7 28.6 15.4 33.4 10.7C32.9 13.8 31.8 16.0 30.0 17.8C25.5 21.1 20.4 23.0 14.5 24.1L16.1 20.2Z"
        fill="currentColor"
      />
      {/* Bottom wing bar */}
      <path
        d="M13.9 26.2C20.5 24.9 26.7 21.8 31.7 17.5C31.1 20.6 29.9 22.8 27.8 24.5C23.3 27.5 18.2 29.1 12.4 29.9L13.9 26.2Z"
        fill="currentColor"
      />
    </svg>
  );
}
