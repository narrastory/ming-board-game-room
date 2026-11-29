import os

from pybind11.setup_helpers import Pybind11Extension, build_ext
from setuptools import setup


class BuildExt(build_ext):
    def build_extensions(self):
        if self.compiler.compiler_type == "mingw32":
            for extension in self.extensions:
                # pybind11 supplies MSVC flags on Windows even when setuptools selects GCC.
                extension.extra_compile_args = ["-std=c++20", "-O3", "-g0", "-fvisibility=hidden"]
                extension.extra_link_args = ["-static-libgcc", "-static-libstdc++", "-static"]
        if os.environ.get("MING_REVERSI_NATIVE_ARCH") == "1":
            for extension in self.extensions:
                extension.extra_compile_args.append("-march=native")
        super().build_extensions()


setup(
    ext_modules=[
        Pybind11Extension(
            "ming_reversi._native",
            ["cpp/board.cpp", "cpp/bindings.cpp", "cpp/endgame.cpp", "cpp/search_tree.cpp",
             "cpp/search_forest.cpp", "cpp/search_bindings.cpp"],
            depends=["cpp/board.hpp", "cpp/search.hpp"],
            cxx_std=20,
        )
    ],
    cmdclass={"build_ext": BuildExt},
)
