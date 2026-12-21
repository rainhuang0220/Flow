// On macOS the Chrome updater may inherit Crashpad's pipe after Chrome exits.
// Await Chrome itself and keep a residual log pipe from holding the test open.
module.exports=async function closeBrowser(browser){
  const child=browser?.process()
  await browser?.close()
  child?.stderr?.unref?.()
  child?.stdout?.unref?.()
}
