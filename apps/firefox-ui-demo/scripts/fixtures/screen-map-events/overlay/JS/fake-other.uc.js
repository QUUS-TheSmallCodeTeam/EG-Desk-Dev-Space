function mountElsewhere() {
  return renderRow('다른 파일', () => { actor.sendAsyncMessage('fx:other-file-topic', {}) })
}
