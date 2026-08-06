import execWordmarkBlack from "../../src-tauri/icons/text-only-black/exec-text-only-black-128x128.png";
import execWordmarkWhite from "../../src-tauri/icons/text-only-white/exec-text-only-white-128x128.png";

interface ExecWordmarkProps {
  className?: string;
}

/** The canonical compact Exec wordmark shared by product entry surfaces. */
export function ExecWordmark({
  className = "",
}: ExecWordmarkProps): React.JSX.Element {
  return (
    <div className={`relative h-7 w-20 overflow-hidden ${className}`}>
      <img
        className="absolute left-0 top-1/2 h-20 w-20 -translate-y-1/2 object-contain dark:hidden"
        src={execWordmarkBlack}
        alt="Exec"
      />
      <img
        className="absolute left-0 top-1/2 hidden h-20 w-20 -translate-y-1/2 object-contain dark:block"
        src={execWordmarkWhite}
        alt="Exec"
      />
    </div>
  );
}
