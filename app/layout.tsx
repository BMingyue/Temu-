import type {Metadata} from 'next';
import './globals.css';
import './mingyue-theme.css';
export const metadata:Metadata={title:'明月工作台'};
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="zh-CN"><body>{children}</body></html>}
