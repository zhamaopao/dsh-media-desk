// 测试专用 react 桩：client/i18n.js 只用 React 的极小面（若有），node --test 下无宿主 react。
// util.js 的渲染管线不触 React API，桩导出空对象即可满足 import 解析。
export default {}
export const useState = () => [undefined, () => {}]
export const useEffect = () => {}
export const useMemo = fn => fn()
export const useRef = () => ({ current: null })
