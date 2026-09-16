interface ExecWordmarkProps {
  className?: string;
}

const EXEC_WORDMARK_BLACK =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAAA8klEQVR42u3aURKDIAwFQNrx/ld+vUJHMIDsfqvRGkOGpjUAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACgzufP41IUKwPuddT1Uvj7Tov99Q2cTQJIAPQAz6xBd+Kn4/zKc2c+89B3rQIc7iroatN5/ZndeMUzT42tAmgCkQDoAYrXtlHykhgqAHtUgLbIXkUe6vjbQf/vqABIAEvABveYAceftCzEVjBLbQVXNTxZoanSAyABkADYCl5qOCKTB2Lv9hRRAXjNWHhvBdhxLPyJ8Xhj4VgCkAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAsJUfpoEgP8NEfl4AAAAASUVORK5CYII=";

const EXEC_WORDMARK_WHITE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAYAAADDPmHLAAABCklEQVR42u3awQ6DIAwAUFj2/7/Mrju4RAa0Ku+dRVbTlUIoBQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAIhTzzzUWmvDE9VaR+Y5M37m+6Jizp775T+wNwkgAdADLFiD/lmneuf9Hh85NjPm2T2BCrC59+qutifDj96f2Y1HxJw9twqgCUQCoAeIXNtmifg9V4tZBSCvAmTo3RmMdPxP0Bu/CqAJxBJwYb1N2NHzOy0Lv76Xo2ByjoKjGp5V27WnVw8VQBOIBEAPkHEsGnU5YmRnsDrm7GNoFaC4EpaWiT0V4I7Xwldcj3ctHEsAEgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA7uYDlReAPEMv/OcAAAAASUVORK5CYII=";

/** The canonical compact Exec wordmark shared by product entry surfaces. */
export function ExecWordmark({
  className = "",
}: ExecWordmarkProps): React.JSX.Element {
  return (
    <div
      className={`relative flex h-7 w-20 items-center justify-center overflow-hidden ${className}`.trim()}
    >
      <img
        className="h-20 w-20 shrink-0 object-contain dark:hidden"
        src={EXEC_WORDMARK_BLACK}
        alt="Exec"
        loading="eager"
        decoding="sync"
      />
      <img
        className="hidden h-20 w-20 shrink-0 object-contain dark:block"
        src={EXEC_WORDMARK_WHITE}
        alt="Exec"
        loading="eager"
        decoding="sync"
      />
    </div>
  );
}
