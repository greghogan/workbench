fun verifyWordCount() {
    check(words("") == 0) { "Empty input should have no words" }
    check(words("   ") == 0) { "Spaces should have no words" }
    check(words(" one  two ") == 2) { "Repeated and surrounding spaces should be ignored" }
    check(words("你好 lumière") == 2) { "Unicode words should be counted" }
}
