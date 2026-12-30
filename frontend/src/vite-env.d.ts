/// <reference types="vite/client" />

/** 构建时注入的时间戳构建号，用于 App 壳比对线上 version.json 判断是否已部署新版本 */
declare const __APP_BUILD_ID__: string;
