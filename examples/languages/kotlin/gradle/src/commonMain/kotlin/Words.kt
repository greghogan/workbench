fun words(value: String): Int = value.split(" ").count { it.isNotBlank() }
