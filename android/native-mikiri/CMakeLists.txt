cmake_minimum_required(VERSION 3.16)
project(paipu_mikiri_jni LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

set(MIKIRI_SRC_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../../.build-cache/mikiri"
    CACHE PATH "Path to nanomena/mikiri source tree")

if(NOT EXISTS "${MIKIRI_SRC_DIR}/src/mikiri/core/runtime.cpp")
    message(FATAL_ERROR
        "Mikiri source tree not found at '${MIKIRI_SRC_DIR}'. "
        "Clone https://github.com/nanomena/mikiri into .build-cache/mikiri or pass -DMIKIRI_SRC_DIR=...")
endif()

set(MIKIRI_CORE_SOURCES
    "${MIKIRI_SRC_DIR}/src/mikiri/core/model.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/core/sha256.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/core/runtime.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/core/c_api.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/riichi/dp_distance.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/riichi/projection.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/riichi/mjai_session.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/riichi/session_cache.cpp"
    "${MIKIRI_SRC_DIR}/src/mikiri/riichi/session_c_api.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/bots_embedded.cpp"
    "${CMAKE_CURRENT_SOURCE_DIR}/mikiri_batch.cpp"
)

if(CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|AMD64|amd64)$" AND CMAKE_CXX_COMPILER_ID MATCHES "^(GNU|Clang)$" AND NOT ANDROID)
    foreach(isa IN ITEMS baseline avx2 avx512)
        add_library(mikiri_gemm_${isa} OBJECT "${MIKIRI_SRC_DIR}/src/mikiri/core/gemm.cpp")
        target_include_directories(mikiri_gemm_${isa} PRIVATE "${MIKIRI_SRC_DIR}/src")
        target_compile_definitions(mikiri_gemm_${isa} PRIVATE MIKIRI_GEMM=linear_f32_${isa})
        list(APPEND MIKIRI_CORE_SOURCES $<TARGET_OBJECTS:mikiri_gemm_${isa}>)
    endforeach()
    target_compile_options(mikiri_gemm_avx2 PRIVATE -mavx2 -mfma)
    target_compile_options(mikiri_gemm_avx512 PRIVATE -mavx512f -mfma)
    list(APPEND MIKIRI_CORE_SOURCES "${MIKIRI_SRC_DIR}/src/mikiri/core/gemm_dispatch.cpp")
elseif((ANDROID AND ANDROID_ABI STREQUAL "arm64-v8a") OR (CMAKE_SYSTEM_PROCESSOR MATCHES "^(aarch64|arm64|ARM64)$" AND NOT APPLE))
    # Phase 4A: L1-blocked BF16 panel NEON FP32 GEMM (0.0 diff vs upstream NEON, ~1.92x faster).
    list(APPEND MIKIRI_CORE_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/gemm_arm64_panel.cpp")
else()
    list(APPEND MIKIRI_CORE_SOURCES "${MIKIRI_SRC_DIR}/src/mikiri/core/gemm.cpp")
endif()

add_library(paipu_mikiri_core STATIC ${MIKIRI_CORE_SOURCES})
target_include_directories(paipu_mikiri_core PUBLIC
    "${MIKIRI_SRC_DIR}/src"
    "${CMAKE_CURRENT_SOURCE_DIR}"
)

if(NOT MSVC)
    target_compile_options(paipu_mikiri_core PRIVATE -O3 -Wall -Wextra)
    if(ANDROID AND ANDROID_ABI STREQUAL "armeabi-v7a")
        target_compile_options(paipu_mikiri_core PRIVATE -mfpu=neon)
    endif()
endif()

if(ANDROID)
    add_library(mikiri_jni SHARED "${CMAKE_CURRENT_SOURCE_DIR}/mikiri_jni.cpp")
    target_link_libraries(mikiri_jni PRIVATE paipu_mikiri_core log)
    target_compile_options(mikiri_jni PRIVATE -O3 -fvisibility=hidden)
    target_link_options(mikiri_jni PRIVATE -Wl,--gc-sections -Wl,-z,max-page-size=16384)
else()
    add_executable(mikiri_parity_cli "${CMAKE_CURRENT_SOURCE_DIR}/mikiri_parity_cli.cpp")
    target_link_libraries(mikiri_parity_cli PRIVATE paipu_mikiri_core)
endif()
