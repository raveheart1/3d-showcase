/// <reference types="vite/client" />

declare module '*.glsl' {
  const source: string;
  export default source;
}

declare module '*?worker' {
  const ctor: new () => Worker;
  export default ctor;
}
