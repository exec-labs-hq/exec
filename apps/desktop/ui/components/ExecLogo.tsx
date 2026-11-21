import logo from '../../src-tauri/icons/128x128.png';

export function ExecLogo({ className }: { className?: string }): React.JSX.Element {
  return <img src={logo} alt="Exec" width={88} height={88} className={className} draggable={false} />;
}
